import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {action && <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>{action}</div>}
    </div>
  );
}

export function SectionHeading({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 12, marginBottom: 10 }}>
      <div>
        <h2 className="apple-section-title" style={{ marginBottom: subtitle ? 2 : 0 }}>
          {title}
        </h2>
        {subtitle && (
          <div style={{ fontSize: "var(--text-body-sm)", color: "var(--apple-label-2)", marginLeft: 2 }}>
            {subtitle}
          </div>
        )}
      </div>
      {action}
    </div>
  );
}

export function GroupedList({
  children,
  style,
}: {
  children: ReactNode;
  style?: React.CSSProperties;
}) {
  return (
    <div className="apple-group" style={style}>
      {children}
    </div>
  );
}

export function GroupedRow({
  children,
  hover = false,
  style,
}: {
  children: ReactNode;
  hover?: boolean;
  style?: React.CSSProperties;
}) {
  return (
    <div className={`apple-row ${hover ? "apple-row-hover" : ""}`} style={style}>
      {children}
    </div>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: T; label: ReactNode; ariaLabel?: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="tablist">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="tab"
          aria-selected={value === opt.value}
          aria-label={opt.ariaLabel}
          className={`segmented-btn ${value === opt.value ? "active" : ""}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyStateCard({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="card empty-state" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
      {icon && <div style={{ color: "var(--apple-label-3)", marginBottom: 4 }}>{icon}</div>}
      <div style={{ fontSize: 17, fontWeight: 600, color: "var(--apple-label)" }}>{title}</div>
      {description && (
        <div style={{ fontSize: 14.5, color: "var(--apple-label-2)", maxWidth: 460 }}>{description}</div>
      )}
      {action && <div style={{ marginTop: 8 }}>{action}</div>}
    </div>
  );
}

export function SheetModal({
  open,
  onClose,
  title,
  subtitle,
  width = 560,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  width?: number;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="sheet-panel" style={{ width: `min(${width}px, 94vw)` }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, marginBottom: 18 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: "-0.02em" }}>{title}</h2>
            {subtitle && (
              <div style={{ fontSize: 14, color: "var(--apple-label-2)", marginTop: 3 }}>{subtitle}</div>
            )}
          </div>
          <button type="button" className="btn" onClick={onClose} aria-label="Done">
            <X size={16} /> Done
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function DisclosureSection({
  title,
  subtitle,
  defaultOpen = false,
  children,
}: {
  title: string;
  subtitle?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="apple-group">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{
          width: "100%",
          background: "transparent",
          border: "none",
          color: "inherit",
          padding: "14px 18px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          cursor: "pointer",
          textAlign: "left",
        }}
      >
        <div>
          <div style={{ fontSize: 15.5, fontWeight: 600 }}>{title}</div>
          {subtitle && (
            <div style={{ fontSize: 13.5, color: "var(--apple-label-2)", marginTop: 2 }}>{subtitle}</div>
          )}
        </div>
        {open ? (
          <ChevronDown size={18} color="var(--apple-label-2)" />
        ) : (
          <ChevronRight size={18} color="var(--apple-label-2)" />
        )}
      </button>
      {open && (
        <div style={{ borderTop: "1px solid var(--apple-sep)", padding: "14px 18px" }}>{children}</div>
      )}
    </div>
  );
}
