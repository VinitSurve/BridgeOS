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
        val t0 = System.nanoTime()
        val clean = PathSanitizer.sanitizeRemotePath(virtualPath) ?: "/"
        val dir = resolveSafeFile(clean)
        val entriesArr = JSONArray()
        if (dir != null && dir.exists() && dir.isDirectory) {
            val rawFiles = dir.listFiles() ?: emptyArray()
            val filtered = if (query.isNullOrBlank()) {
                rawFiles.toList()
            } else {
                rawFiles.filter { it.name.contains(query, ignoreCase = true) }
            }
            val children = filtered.sortedWith(compareBy({ !it.isDirectory }, { it.name.lowercase() }))
            val prefix = if (clean == "/") "" else clean
            val mimeMap = MimeTypeMap.getSingleton()
            for (child in children) {
                val rel = "$prefix/${child.name}"
                val isDir = child.isDirectory
                val ext = if (isDir) "" else child.extension.lowercase()
                val mime = if (isDir) {
                    "inode/directory"
                } else {
                    mimeMap.getMimeTypeFromExtension(ext) ?: "application/octet-stream"
                }
                entriesArr.put(
                    JSONObject().apply {
                        put("id", rel)
                        put("name", child.name)
                        put("path", rel)
                        put("parentPath", clean)
                        put("isDirectory", isDir)
                        put("sizeBytes", if (isDir) 0L else child.length())
                        put("mimeType", mime)
                        put("modifiedAt", child.lastModified())
                    },
                )
            }
        }
        val elapsedMs = (System.nanoTime() - t0) / 1_000_000L
        return JSONObject().apply {
            put("path", clean)
            put("entries", entriesArr)
            put("elapsedMs", elapsedMs)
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

    fun generateFileThumbnail(relativePath: String): Pair<String, String>? {
        val file = resolveSafeFile(relativePath) ?: return null
        if (!file.exists() || !file.isFile) return null
        val ext = file.extension.lowercase()
        val cacheDir = File(context.cacheDir, "bridgeos_thumbs").apply { mkdirs() }
        val cacheKey = "${file.absolutePath}:${file.length()}:${file.lastModified()}"
        val keyHash = java.security.MessageDigest.getInstance("SHA-256")
            .digest(cacheKey.toByteArray())
            .joinToString("") { "%02x".format(it) }
        val cached = File(cacheDir, "$keyHash.jpg")
        if (cached.exists() && cached.length() > 0) {
            return Pair(Base64.encodeToString(cached.readBytes(), Base64.NO_WRAP), "image/jpeg")
        }

        val bmp: Bitmap? = try {
            when (ext) {
                "jpg", "jpeg", "png", "webp", "gif", "heic", "heif" -> {
                    val opts = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    android.graphics.BitmapFactory.decodeFile(file.absolutePath, opts)
                    val maxDim = maxOf(opts.outWidth, opts.outHeight).coerceAtLeast(1)
                    val sample = (maxDim / 240).coerceAtLeast(1)
                    val decodeOpts = android.graphics.BitmapFactory.Options().apply { inSampleSize = sample }
                    android.graphics.BitmapFactory.decodeFile(file.absolutePath, decodeOpts)
                }
                "mp4", "mov", "mkv", "webm", "3gp", "m4v" -> {
                    val retriever = MediaMetadataRetriever()
                    try {
                        retriever.setDataSource(file.absolutePath)
                        retriever.getFrameAtTime(1_000_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                            ?: retriever.frameAtTime
                    } finally {
                        retriever.release()
                    }
                }
                "pdf" -> {
                    val pfd = android.os.ParcelFileDescriptor.open(file, android.os.ParcelFileDescriptor.MODE_READ_ONLY)
                    val renderer = android.graphics.pdf.PdfRenderer(pfd)
                    try {
                        if (renderer.pageCount > 0) {
                            val page = renderer.openPage(0)
                            val w = 240
                            val h = (240f * page.height / page.width.coerceAtLeast(1)).toInt().coerceIn(120, 360)
                            val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                            out.eraseColor(android.graphics.Color.WHITE)
                            page.render(out, null, null, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            page.close()
                            out
                        } else null
                    } finally {
                        renderer.close()
                        pfd.close()
                    }
                }
                else -> null
            }
        } catch (_: Exception) {
            null
        } ?: return null

        val nonNullBmp = bmp ?: return null
        return try {
            val out = ByteArrayOutputStream()
            nonNullBmp.compress(Bitmap.CompressFormat.JPEG, 72, out)
            val bytes = out.toByteArray()
            cached.writeBytes(bytes)
            Pair(Base64.encodeToString(bytes, Base64.NO_WRAP), "image/jpeg")
        } catch (_: Exception) {
            null
        }
    }

    fun loadFilePreview(relativePath: String): JSONObject {
        val file = resolveSafeFile(relativePath)
            ?: return JSONObject().put("ok", false).put("error", "Invalid path")
        if (!file.exists() || !file.isFile) {
            return JSONObject().put("ok", false).put("error", "File not found")
        }
        val ext = file.extension.lowercase()
        val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            ?: "application/octet-stream"
        val res = JSONObject()
            .put("ok", true)
            .put("path", relativePath)
            .put("name", file.name)
            .put("ext", ext)
            .put("mimeType", mime)
            .put("sizeBytes", file.length())
            .put("modifiedAt", file.lastModified())

        return try {
            when {
                ext in setOf("jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "svg") -> {
                    val maxBytes = 2 * 1024 * 1024L
                    if (file.length() <= maxBytes) {
                        res.put("kind", "image")
                        res.put("dataB64", Base64.encodeToString(file.readBytes(), Base64.NO_WRAP))
                    } else {
                        val thumb = generateFileThumbnail(relativePath)
                        res.put("kind", "image")
                        res.put("dataB64", thumb?.first ?: "")
                        res.put("truncated", true)
                    }
                }
                ext == "pdf" -> {
                    if (file.length() <= 8 * 1024 * 1024L) {
                        res.put("kind", "pdf")
                        res.put("dataB64", Base64.encodeToString(file.readBytes(), Base64.NO_WRAP))
                    } else {
                        res.put("kind", "unsupported")
                        res.put("reason", "PDF exceeds 8 MB inline preview limit; use Download.")
                    }
                }
                ext in setOf(
                    "txt", "md", "markdown", "csv", "json", "xml", "yaml", "yml",
                    "ts", "tsx", "js", "jsx", "kt", "java", "rs", "py", "sh", "css", "html", "log"
                ) -> {
                    val maxText = 512 * 1024
                    val toRead = minOf(maxText.toLong(), file.length()).toInt()
                    val bytes = ByteArray(toRead)
                    file.inputStream().use { it.read(bytes) }
                    res.put("kind", "text")
                    res.put("text", String(bytes, Charsets.UTF_8))
                    res.put("truncated", file.length() > maxText)
                }
                ext == "zip" -> {
                    val entries = org.json.JSONArray()
                    java.util.zip.ZipInputStream(java.io.BufferedInputStream(file.inputStream())).use { zis ->
                        var entry = zis.nextEntry
                        var count = 0
                        while (entry != null && count < 200) {
                            entries.put(
                                JSONObject()
                                    .put("name", entry.name)
                                    .put("size", entry.size)
                                    .put("isDirectory", entry.isDirectory)
                            )
                            count++
                            entry = zis.nextEntry
                        }
                    }
                    res.put("kind", "archive")
                    res.put("entries", entries)
                }
                ext in setOf("mp4", "mov", "mkv", "webm", "3gp", "m4v") -> {
                    res.put("kind", "video")
                }
                ext in setOf("mp3", "wav", "m4a", "aac", "ogg", "flac") -> {
                    res.put("kind", "audio")
                }
                else -> {
                    res.put("kind", "unsupported")
                }
            }
            res
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: "Preview failed")
        }
    }

    fun readFileStreamChunk(relativePath: String, offset: Long, length: Int, reqId: String = ""): JSONObject {
        val t0 = System.nanoTime()
        if (relativePath.startsWith("content://")) {
            return try {
                val uri = Uri.parse(relativePath)
                val pfd = context.contentResolver.openFileDescriptor(uri, "r")
                    ?: return JSONObject().put("ok", false).put("reqId", reqId).put("error", "Cannot open content URI")
                pfd.use {
                    val total = it.statSize.coerceAtLeast(0L)
                    val safeOffset = offset.coerceIn(0L, total)
                    val safeLen = length.coerceIn(1, 256 * 1024)
                    val toRead = minOf(safeLen.toLong(), total - safeOffset).toInt()
                    val buf = ByteArray(toRead)
                    if (toRead > 0) {
                        FileInputStream(it.fileDescriptor).use { fis ->
                            fis.channel.position(safeOffset)
                            var filled = 0
                            while (filled < toRead) {
                                val r = fis.read(buf, filled, toRead - filled)
                                if (r <= 0) break
                                filled += r
                            }
                        }
                    }
                    val mime = context.contentResolver.getType(uri) ?: "video/mp4"
                    val elapsedMs = (System.nanoTime() - t0) / 1_000_000L
                    JSONObject()
                        .put("ok", true)
                        .put("reqId", reqId)
                        .put("path", relativePath)
                        .put("offset", safeOffset)
                        .put("length", toRead)
                        .put("totalBytes", total)
                        .put("mimeType", mime)
                        .put("eof", safeOffset + toRead >= total)
                        .put("elapsedMs", elapsedMs)
                        .put("dataB64", Base64.encodeToString(buf, Base64.NO_WRAP))
                }
            } catch (e: Exception) {
                JSONObject().put("ok", false).put("reqId", reqId).put("error", e.message ?: "Content stream error")
            }
        }
        val file = resolveSafeFile(relativePath)
            ?: return JSONObject().put("ok", false).put("reqId", reqId).put("error", "Invalid path")
        if (!file.exists() || !file.isFile) {
            return JSONObject().put("ok", false).put("reqId", reqId).put("error", "File not found")
        }
        val total = file.length()
        val safeOffset = offset.coerceIn(0L, total)
        val safeLen = length.coerceIn(1, 256 * 1024)
        val toRead = minOf(safeLen.toLong(), total - safeOffset).toInt()
        val buf = ByteArray(toRead)
        if (toRead > 0) {
            java.io.RandomAccessFile(file, "r").use { raf ->
                raf.seek(safeOffset)
                raf.readFully(buf)
            }
        }
        val ext = file.extension.lowercase()
        val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            ?: when (ext) {
                "mp4", "m4v" -> "video/mp4"
                "mov" -> "video/quicktime"
                "webm" -> "video/webm"
                "mkv" -> "video/x-matroska"
                "mp3" -> "audio/mpeg"
                "m4a" -> "audio/mp4"
                "wav" -> "audio/wav"
                else -> "application/octet-stream"
            }
        val elapsedMs = (System.nanoTime() - t0) / 1_000_000L
        return JSONObject()
            .put("ok", true)
            .put("reqId", reqId)
            .put("path", relativePath)
            .put("offset", safeOffset)
            .put("length", toRead)
            .put("totalBytes", total)
            .put("mimeType", mime)
            .put("eof", safeOffset + toRead >= total)
            .put("elapsedMs", elapsedMs)
            .put("dataB64", Base64.encodeToString(buf, Base64.NO_WRAP))
    }

    data class MediaStreamDescriptor(
        val totalBytes: Long,
        val mimeType: String,
        val openAtOffset: (Long) -> java.io.InputStream?,
    )

    fun openMediaStreamDescriptor(relativePath: String): MediaStreamDescriptor? {
        if (relativePath.startsWith("content://")) {
            val uri = Uri.parse(relativePath)
            val pfd = context.contentResolver.openFileDescriptor(uri, "r") ?: return null
            val total = pfd.statSize.coerceAtLeast(0L)
            pfd.close()
            val mime = context.contentResolver.getType(uri) ?: "video/mp4"
            return MediaStreamDescriptor(total, mime) { offset ->
                val fd = context.contentResolver.openFileDescriptor(uri, "r") ?: return@MediaStreamDescriptor null
                val fis = FileInputStream(fd.fileDescriptor)
                if (offset > 0) fis.channel.position(offset)
                object : java.io.FilterInputStream(fis) {
                    override fun close() {
                        try { super.close() } finally { fd.close() }
                    }
                }
            }
        }
        val file = resolveSafeFile(relativePath) ?: return null
        if (!file.exists() || !file.isFile) return null
        val ext = file.extension.lowercase()
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            ?: when (ext) {
                "mp4", "m4v" -> "video/mp4"
                "mov" -> "video/quicktime"
                "webm" -> "video/webm"
                "mkv" -> "video/x-matroska"
                "mp3" -> "audio/mpeg"
                "m4a" -> "audio/mp4"
                "wav" -> "audio/wav"
                else -> "application/octet-stream"
            }
        return MediaStreamDescriptor(file.length(), mime) { offset ->
            val fis = FileInputStream(file)
            if (offset > 0) fis.channel.position(offset)
            fis
        }
    }
}
