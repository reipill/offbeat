// The app's own dropdown, used instead of the system's so it looks the same everywhere.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons";

export interface Option<T extends string | number> {
  value: T;
  label: string;
}

export function Select<T extends string | number>({ value, options, onChange, label, className }: { value: T; options: Option<T>[]; onChange: (v: T) => void; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", time: 0 });
  const id = useId();
  const now = options.findIndex((o) => o.value === value);

  const show = () => {
    setAt(Math.max(0, now));
    setOpen(true);
  };
  const pick = (i: number) => {
    setOpen(false);
    button.current?.focus();
    if (options[i] && options[i].value !== value) onChange(options[i].value);
  };

  // Under the button, or above it when there's more room there.
  useLayoutEffect(() => {
    const el = list.current;
    const b = button.current?.getBoundingClientRect();
    if (!open || !el || !b) return;
    const below = window.innerHeight - b.bottom - 12;
    const above = b.top - 12;
    const up = below < Math.min(el.scrollHeight, 240) && above > below;
    el.style.maxHeight = `${Math.min(340, up ? above : below)}px`;
    el.style.minWidth = `${b.width}px`;
    el.style.left = `${Math.max(8, Math.min(b.left, window.innerWidth - Math.max(el.offsetWidth, b.width) - 8))}px`;
    if (up) el.style.bottom = `${window.innerHeight - b.top + 4}px`;
    else el.style.top = `${b.bottom + 4}px`;
    el.classList.toggle("up", up);
  }, [open]);
  useLayoutEffect(() => {
    if (open) list.current?.children[at]?.scrollIntoView({ block: "nearest" });
  }, [open, at]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!list.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const shut = () => setOpen(false);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", shut);
    window.addEventListener("blur", shut);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", shut);
      window.removeEventListener("blur", shut);
    };
  }, [open]);

  const key = (e: React.KeyboardEvent) => {
    const last = options.length - 1;
    const go = (i: number) => (e.preventDefault(), open ? setAt(Math.min(last, Math.max(0, i))) : show());
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home" && open) go(0);
    else if (e.key === "End" && open) go(last);
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      if (open) pick(at);
      else show();
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      setOpen(false);
    } else if (e.key === "Tab") setOpen(false);
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typing jumps to the option that starts that way.
      e.stopPropagation();
      const t = typed.current;
      t.text = (Date.now() - t.time < 700 ? t.text : "") + e.key.toLowerCase();
      t.time = Date.now();
      const i = options.findIndex((o) => o.label.toLowerCase().startsWith(t.text));
      if (i >= 0) open ? setAt(i) : onChange(options[i].value);
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`select ${open ? "open" : ""} ${className ?? ""}`}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${at}` : undefined}
        aria-label={label}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={key}
      >
        <span>{options[now]?.label ?? ""}</span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open &&
        createPortal(
          <div ref={list} id={id} className="select-list" role="listbox" onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()}>
            {options.map((o, i) => (
              <div key={o.value} id={`${id}-${i}`} role="option" aria-selected={i === now} className={i === at ? "at" : ""} onPointerMove={() => i !== at && setAt(i)} onClick={() => pick(i)}>
                <Icon name="check" size={15} />
                <span>{o.label}</span>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
