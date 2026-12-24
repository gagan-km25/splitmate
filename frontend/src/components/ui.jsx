import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, X } from 'lucide-react';

// Portal to document.body: ancestors with backdrop-filter/transform/filter
// (e.g. the frosted .topbar) become containing blocks for position: fixed,
// which would clip the overlay to their box instead of covering the viewport.
export function Modal({ title, onClose, children, wide = false }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}

export function Spinner() {
  return (
    <div className="center-block">
      <div className="spinner" aria-label="Loading" />
    </div>
  );
}

export function EmptyState({ title, hint }) {
  return (
    <div className="empty-state">
      <p className="empty-title">{title}</p>
      {hint && <p className="empty-hint">{hint}</p>}
    </div>
  );
}

export function ErrorBanner({ message }) {
  if (!message) return null;
  return (
    <div className="error-banner" role="alert">
      {message}
    </div>
  );
}

export function RoleBadge({ role }) {
  return <span className={`role-badge role-${role}`}>{role}</span>;
}

export function ThemeToggle() {
  const toggle = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('splitmate_theme', next);
  };
  const dark = document.documentElement.dataset.theme === 'dark';
  return (
    <button type="button" className="icon-btn" onClick={toggle} aria-label="Toggle color theme">
      {dark ? <SunGlyph /> : <MoonGlyph />}
    </button>
  );
}

// Tiny inline glyphs keep the toggle dependency-free of icon naming drift.
function SunGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4" />
    </svg>
  );
}

function MoonGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
    </svg>
  );
}

// "Today" in the backend's default APP_TIMEZONE (Asia/Kolkata), so the UI's
// date caps and defaults match server-side validation exactly.
// Deterministic initial-monogram avatar: same name → same hue, always.
const AVATAR_HUES = [222, 258, 288, 340, 12, 32, 152, 178, 205, 42];

export function Avatar({ name, size = 28 }) {
  const text = String(name ?? '?').trim();
  const parts = text.split(/\s+/).filter(Boolean);
  const initials = ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const hue = AVATAR_HUES[hash % AVATAR_HUES.length];
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)), '--av-h': hue }}
      aria-hidden="true"
    >
      {initials.slice(0, 2)}
    </span>
  );
}

const CATEGORY_HUES = {
  Food: 24,
  Groceries: 138,
  Rent: 258,
  Utilities: 198,
  Transport: 40,
  Travel: 172,
  Stay: 322,
  Shopping: 282,
  Entertainment: 350,
  Health: 8,
  Celebration: 48,
  Other: 222,
};

export function CategoryChip({ category }) {
  const known = Object.prototype.hasOwnProperty.call(CATEGORY_HUES, category);
  return (
    <span
      className={`chip category-chip${known ? '' : ' category-unknown'}`}
      style={{ '--cat-h': known ? CATEGORY_HUES[category] : 222 }}
    >
      {category}
    </span>
  );
}

export function todayLocal() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Literal YYYY-MM-DD text input with an attached calendar button: avoids the
// browser's locale dd-mm-yyyy mask while keeping a native picker one click
// away. `value`/`onChange` are plain strings (possibly partial while typing).
export function DateInput({ value, onChange, max, ariaLabel, title, placeholder = 'YYYY-MM-DD' }) {
  const pickerRef = useRef(null);
  const isIsoDate = ISO_DATE_RE.test(value);

  function openPicker() {
    const el = pickerRef.current;
    if (!el) return;
    if (typeof el.showPicker === 'function') {
      el.showPicker();
    } else {
      el.focus();
      el.click();
    }
  }

  return (
    <div className="date-input-wrap">
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        maxLength={10}
        inputMode="numeric"
        aria-label={ariaLabel}
        title={title}
      />
      <button
        type="button"
        className="date-picker-btn"
        onClick={openPicker}
        aria-label={ariaLabel ? `Open calendar — ${ariaLabel}` : 'Open calendar'}
        title="Open calendar"
        tabIndex={-1}
      >
        <Calendar size={14} />
      </button>
      <input
        ref={pickerRef}
        type="date"
        className="date-input-native"
        tabIndex={-1}
        aria-hidden="true"
        value={isIsoDate ? value : ''}
        max={max}
        onChange={(e) => {
          if (e.target.value) onChange(e.target.value);
        }}
      />
    </div>
  );
}
