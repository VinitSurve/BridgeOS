package dev.bridgeos.app.storage

import android.content.ContentUris
import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Size
import android.webkit.MimeTypeMap
import dev.bridgeos.app.crypto.CryptoUtils
import dev.bridgeos.app.protocol.PathSanitizer
import dev.bridgeos.app.protocol.ProtocolConstants
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile
import java.security.MessageDigest

class StorageMediaProvider(private val context: Context) {

    private val storageRoot: File
        get() = Environment.getExternalStorageDirectory()

    private fun resolveSafeFile(virtualPath: String): File? {
        val clean = PathSanitizer.sanitizeRemotePath(virtualPath) ?: return null
        val rootCanonical = storageRoot.canonicalFile
        val target = if (clean == "/") rootCanonical else File(rootCanonical, clean.removePrefix("/"))
        val targetCanonical = target.canonicalFile
        if (targetCanonical.path != rootCanonical.path &&
            !targetCanonical.path.startsWith(rootCanonical.path + File.separator)
        ) {
            return null
        }
        return targetCanonical
    }

    fun listDirectory(virtualPath: String, query: String? = null): JSONObject {
        val clean = PathSanitizer.sanitizeRemotePath(virtualPath) ?: "/"
        val dir = resolveSafeFile(clean)
        val entriesArr = JSONArray()
        if (dir != null && dir.exists() && dir.isDirectory) {
            val children = dir.listFiles()?.sortedWith(compareBy({ !it.isDirectory }, { it.name.lowercase() })) ?: emptyList()
            for (child in children) {
                if (!query.isNullOrBlank() && !child.name.contains(query, ignoreCase = true)) continue
                val rel = "/" + child.canonicalFile.relativeTo(storageRoot.canonicalFile).path.replace(File.separatorChar, '/')
                val ext = child.extension.lowercase()
                val mime = if (child.isDirectory) {
                    "inode/directory"
                } else {
                    MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
                }
                entriesArr.put(
                    JSONObject().apply {
                        put("id", rel)
                        put("name", child.name)
                        put("path", rel)
                        put("parentPath", clean)
                        put("isDirectory", child.isDirectory)
                        put("sizeBytes", if (child.isDirectory) 0L else child.length())
                        put("mimeType", mime)
                        put("modifiedAt", child.lastModified())
                    },
                )
            }
        }
        return JSONObject().apply {
            put("path", clean)
            put("entries", entriesArr)
        }
    }

    fun createDirectory(virtualPath: String): Boolean {
        val target = resolveSafeFile(virtualPath) ?: return false
        return if (target.exists()) target.isDirectory else target.mkdirs()
    }

    fun renamePath(virtualPath: String, newName: String): Boolean {
        if (newName.contains("/") || newName.contains("\\") || newName == ".." || newName == ".") return false
        val target = resolveSafeFile(virtualPath) ?: return false
        val parent = target.parentFile ?: return false
        val dest = File(parent, newName)
        if (!dest.canonicalPath.startsWith(storageRoot.canonicalPath)) return false
        return target.renameTo(dest)
    }

    fun deletePath(virtualPath: String): Boolean {
        val target = resolveSafeFile(virtualPath) ?: return false
        if (target.canonicalPath == storageRoot.canonicalPath) return false
        return if (target.isDirectory) target.deleteRecursively() else target.delete()
    }

    fun writeUploadChunk(
        virtualPath: String,
        offset: Long,
        dataB64: String,
        truncateFirst: Boolean,
    ): Boolean {
        val target = resolveSafeFile(virtualPath) ?: return false
        target.parentFile?.mkdirs()
        val bytes = Base64.decode(dataB64, Base64.DEFAULT)
        RandomAccessFile(target, "rw").use { raf ->
            if (truncateFirst) raf.setLength(0L)
            raf.seek(offset)
            raf.write(bytes)
        }
        return true
    }

    fun verifyFileSha256(virtualPath: String, expectedSha256: String): Pair<Boolean, String?> {
        val target = resolveSafeFile(virtualPath) ?: return false to null
        if (!target.exists() || !target.isFile) return false to null
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(target).use { fis ->
            val buf = ByteArray(65536)
            while (true) {
                val n = fis.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
            }
        }
        val actual = digest.digest().joinToString("") { "%02x".format(it) }
        return actual.equals(expectedSha256, ignoreCase = true) to actual
    }

    fun streamFileForDownload(
        remotePathOrUri: String,
        startOffset: Long = 0L,
        chunkBytes: Int = ProtocolConstants.MAX_FILE_CHUNK_BYTES,
        shouldContinue: () -> Boolean = { true },
        onChunk: (offset: Long, totalBytes: Long, dataB64: String) -> Unit,
    ): Pair<Long, String>? {
        val chunkSize = chunkBytes.coerceIn(16 * 1024, ProtocolConstants.MAX_FILE_CHUNK_BYTES)
        val digest = MessageDigest.getInstance("SHA-256")

        if (remotePathOrUri.startsWith("content://")) {
            val uri = Uri.parse(remotePathOrUri)
            val pfd = context.contentResolver.openAssetFileDescriptor(uri, "r") ?: return null
            val total = pfd.length.takeIf { it >= 0 } ?: 0L
            pfd.close()
            var offset = 0L
            context.contentResolver.openInputStream(uri)?.use { input ->
                val buf = ByteArray(chunkSize)
                while (true) {
                    if (!shouldContinue()) return null
                    val n = input.read(buf)
                    if (n <= 0) break
                    digest.update(buf, 0, n)
                    if (offset + n > startOffset) {
                        val b64 = Base64.encodeToString(buf.copyOf(n), Base64.NO_WRAP)
                        onChunk(offset, maxOf(total, offset + n), b64)
                    }
                    offset += n
                }
            } ?: return null
            val sha = digest.digest().joinToString("") { "%02x".format(it) }
            return offset to sha
        }

        val target = resolveSafeFile(remotePathOrUri) ?: return null
        if (!target.exists() || !target.isFile) return null
        val total = target.length()
        var offset = 0L
        FileInputStream(target).use { fis ->
            val buf = ByteArray(chunkSize)
            while (true) {
                if (!shouldContinue()) return null
                val n = fis.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
                if (offset + n > startOffset) {
                    val b64 = Base64.encodeToString(buf.copyOf(n), Base64.NO_WRAP)
                    onChunk(offset, total, b64)
                }
                offset += n
            }
        }
        val sha = digest.digest().joinToString("") { "%02x".format(it) }
        return total to sha
    }

    fun loadPreviewDataB64(contentUriStr: String, mediaType: String): Pair<String, String>? {
        return try {
            val uri = Uri.parse(contentUriStr)
            if (mediaType == "video") {
                val pfd = context.contentResolver.openAssetFileDescriptor(uri, "r") ?: return null
                val len = pfd.length
                pfd.close()
                // Stream video preview directly up to 6 MB inline; larger videos use Download Original
                if (len in 1..6_000_000L) {
                    val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
                    val mime = context.contentResolver.getType(uri) ?: "video/mp4"
                    return Base64.encodeToString(bytes, Base64.NO_WRAP) to mime
                }
                return null
            }
            val bmp: Bitmap = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                context.contentResolver.loadThumbnail(uri, Size(1280, 1280), null)
            } else {
                @Suppress("DEPRECATION")
                MediaStore.Images.Media.getBitmap(context.contentResolver, uri)
            }
            val stream = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, 82, stream)
            Base64.encodeToString(stream.toByteArray(), Base64.NO_WRAP) to "image/jpeg"
        } catch (_: Exception) {
            null
        }
    }

    fun queryMediaGallery(limit: Int = 100): JSONArray {
        val results = JSONArray()
        queryMediaCollection(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            "image",
            limit / 2,
            results,
        )
        queryMediaCollection(
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
            "video",
            limit / 2,
            results,
        )
        return results
    }

    private fun queryMediaCollection(
        collectionUri: Uri,
        mediaType: String,
        limit: Int,
        out: JSONArray,
    ) {
        val projection = mutableListOf(
            MediaStore.MediaColumns._ID,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.MIME_TYPE,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.WIDTH,
            MediaStore.MediaColumns.HEIGHT,
            MediaStore.MediaColumns.DATE_TAKEN,
            MediaStore.MediaColumns.DATE_MODIFIED,
            MediaStore.MediaColumns.BUCKET_DISPLAY_NAME,
            MediaStore.MediaColumns.BUCKET_ID,
        )
        if (mediaType == "video") {
            projection.add(MediaStore.Video.VideoColumns.DURATION)
        }

        try {
            context.contentResolver.query(
                collectionUri,
                projection.toTypedArray(),
                null,
                null,
                "${MediaStore.MediaColumns.DATE_MODIFIED} DESC",
            )?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                val nameCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
                val mimeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.MIME_TYPE)
                val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
                val wCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.WIDTH)
                val hCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.HEIGHT)
                val takenCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_TAKEN)
                val modCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_MODIFIED)
                val bucketCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.BUCKET_DISPLAY_NAME)
                val bucketIdCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.BUCKET_ID)
                val durCol = if (mediaType == "video") cursor.getColumnIndex(MediaStore.Video.VideoColumns.DURATION) else -1

                var count = 0
                while (cursor.moveToNext() && count < limit) {
                    val id = cursor.getLong(idCol)
                    val uri = ContentUris.withAppendedId(collectionUri, id)
                    val thumbB64 = loadThumbnailB64(uri, mediaType)
                    out.put(
                        JSONObject().apply {
                            put("id", "$mediaType-$id")
                            put("name", cursor.getString(nameCol) ?: "media")
                            put("albumName", cursor.getString(bucketCol) ?: "Camera")
                            put("albumId", cursor.getString(bucketIdCol) ?: "default")
                            put("mediaType", mediaType)
                            put("mimeType", cursor.getString(mimeCol) ?: if (mediaType == "video") "video/mp4" else "image/jpeg")
                            put("sizeBytes", cursor.getLong(sizeCol))
                            put("width", cursor.getInt(wCol))
                            put("height", cursor.getInt(hCol))
                            if (durCol >= 0) put("durationMs", cursor.getLong(durCol))
                            val taken = cursor.getLong(takenCol)
                            put("takenAt", if (taken > 0) taken else cursor.getLong(modCol) * 1000L)
                            put("contentUri", uri.toString())
                            if (thumbB64 != null) put("thumbnailB64", thumbB64)
                        },
                    )
                    count++
                }
            }
        } catch (_: SecurityException) {
            // Permission not granted yet; returns empty list cleanly
        }
    }

    private fun loadThumbnailB64(uri: Uri, mediaType: String): String? {
        return try {
            val bmp: Bitmap = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                context.contentResolver.loadThumbnail(uri, Size(240, 240), null)
            } else if (mediaType == "video") {
                val retriever = MediaMetadataRetriever()
                retriever.setDataSource(context, uri)
                val frame = retriever.frameAtTime
                retriever.release()
                frame ?: return null
            } else {
                @Suppress("DEPRECATION")
                MediaStore.Images.Media.getBitmap(context.contentResolver, uri)
            }
            val stream = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, 70, stream)
            Base64.encodeToString(stream.toByteArray(), Base64.NO_WRAP)
        } catch (_: Exception) {
            null
        }
    }
}
