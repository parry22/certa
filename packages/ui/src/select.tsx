"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { cn } from "./cn.js";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  options: readonly SelectOption[];
  /** The trigger's id, so a `<label htmlFor>` names it. */
  id?: string;
  /** Submitted with the form through a hidden input. */
  name?: string;
  /** Controlled value; pair with `onChange`. */
  value?: string;
  /** Uncontrolled starting value. Default: the first option. */
  defaultValue?: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  /** Classes for the trigger (height, background). */
  className?: string;
  /** Classes for the wrapper, for its size in a flex or grid row. */
  containerClassName?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  "aria-label"?: string;
}

/** Room the list needs below the trigger before it opens upwards instead. */
const LIST_MAX_HEIGHT = 264;

/**
 * A dropdown in the product's style, in place of the browser's native `<select>`: the list
 * stays inside the page, keeps the trigger's width, scrolls when long and opens upwards near
 * the bottom of the screen. Keyboard: arrows, Home/End, Enter/Space, Escape, and typing the
 * first letters of an option. Works in plain forms (hidden input) and as a controlled field.
 */
export function Select({
  options,
  id,
  name,
  value,
  defaultValue,
  onChange,
  disabled,
  className,
  containerClassName,
  ...aria
}: SelectProps) {
  const autoId = useId();
  const triggerId = id ?? `${autoId}-trigger`;
  const listId = `${autoId}-list`;
  const controlled = value !== undefined;
  const [inner, setInner] = useState(defaultValue ?? options[0]?.value ?? "");
  const current = controlled ? value : inner;
  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === current),
  );
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(selectedIndex);
  const [upwards, setUpwards] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });

  const choose = useCallback(
    (i: number) => {
      const o = options[i];
      if (!o) return;
      if (!controlled) setInner(o.value);
      if (o.value !== current) onChange?.(o.value);
      setOpen(false);
      trigger.current?.focus();
    },
    [options, controlled, current, onChange],
  );

  const show = useCallback(() => {
    if (disabled) return;
    const r = trigger.current?.getBoundingClientRect();
    if (r) setUpwards(window.innerHeight - r.bottom < LIST_MAX_HEIGHT && r.top > LIST_MAX_HEIGHT);
    setActive(selectedIndex);
    setOpen(true);
  }, [disabled, selectedIndex]);

  // Close on a click or focus anywhere else.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
    };
  }, [open]);

  // Keep the highlighted option in view while moving through a long list.
  useLayoutEffect(() => {
    if (!open) return;
    const el = list.current?.children[active] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    const last = options.length - 1;
    const move = (i: number) => {
      e.preventDefault();
      if (!open) show();
      setActive(Math.min(last, Math.max(0, i)));
    };
    switch (e.key) {
      case "ArrowDown":
        return open ? move(active + 1) : move(selectedIndex);
      case "ArrowUp":
        return open ? move(active - 1) : move(selectedIndex);
      case "Home":
        return move(0);
      case "End":
        return move(last);
      case "Enter":
      case " ":
        e.preventDefault();
        return open ? choose(active) : show();
      case "Escape":
        if (open) {
          e.preventDefault();
          setOpen(false);
        }
        return;
      case "Tab":
        setOpen(false);
        return;
      default:
        if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const now = Date.now();
          const t = typed.current;
          t.text = (now - t.at < 700 ? t.text : "") + e.key.toLowerCase();
          t.at = now;
          const from = open ? active : selectedIndex;
          const order = [...options.keys()].map((k) => (from + 1 + k) % options.length);
          const hit =
            order.find((i) => options[i]!.label.toLowerCase().startsWith(t.text)) ??
            order.find((i) => options[i]!.label.toLowerCase().includes(t.text));
          if (hit !== undefined) {
            if (open) setActive(hit);
            else choose(hit);
          }
        }
    }
  }

  const selected = options[selectedIndex];
  return (
    <div ref={root} className={cn("relative", containerClassName)}>
      {name ? <input type="hidden" name={name} value={current} /> : null}
      <button
        ref={trigger}
        id={triggerId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        {...aria}
        className={cn(
          "flex h-11 w-full items-center justify-between gap-2 rounded-lg border bg-paper px-3.5 text-left text-[14px] text-ink outline-none transition-colors",
          "focus-visible:border-white/40 disabled:cursor-not-allowed disabled:opacity-50",
          open ? "border-white/40" : "border-white/[0.12] hover:border-white/25",
          aria["aria-invalid"] ? "border-negative" : null,
          className,
        )}
      >
        <span className="min-w-0 truncate">{selected?.label ?? ""}</span>
        <svg
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className={cn(
            "h-4 w-4 shrink-0 text-ink-muted transition-transform duration-150",
            open ? "rotate-180" : null,
          )}
        >
          <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open ? (
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-labelledby={triggerId}
          tabIndex={-1}
          style={{ maxHeight: LIST_MAX_HEIGHT }}
          className={cn(
            "absolute right-0 left-0 z-50 overflow-y-auto overscroll-contain rounded-xl border border-white/[0.12] bg-[#161616] p-1 shadow-[0_16px_40px_rgba(0,0,0,0.55)]",
            upwards ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          {options.map((o, i) => {
            const isSelected = i === selectedIndex;
            return (
              <li
                key={o.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={isSelected}
                onPointerEnter={() => setActive(i)}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
                className={cn(
                  "flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-[14px]",
                  i === active ? "bg-white/[0.08] text-ink" : "text-ink/85",
                )}
              >
                <span className="min-w-0 break-words">{o.label}</span>
                {isSelected ? (
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className="h-4 w-4 shrink-0"
                  >
                    <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.5" />
                  </svg>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
