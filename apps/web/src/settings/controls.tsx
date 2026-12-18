import { useEffect, useId, useState, type ReactNode } from "react";
import { InfoTip, Switch } from "../ui";

/** A titled group of settings. Background detail goes in `info`, behind an icon. */
export function Section({
  id,
  title,
  info,
  busy,
  children,
}: {
  id?: string;
  title: string;
  info?: ReactNode;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <section id={id} tabIndex={id ? -1 : undefined} aria-busy={busy || undefined} className="settings-section">
      <div className="settings-heading">
        <h2>{title}</h2>
        {info ? <InfoTip label={`About ${title}`}>{info}</InfoTip> : null}
      </div>
      <div className="settings-body">{children}</div>
    </section>
  );
}

/** A setting that is on or off, with its explanation one tap away. */
export function SettingSwitch({
  label,
  description,
  about,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description?: string;
  /** Names the info button; defaults to "About <label>". */
  about?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="setting-row">
      <span className="setting-label">
        <label htmlFor={id}>{label}</label>
        {description ? (
          <InfoTip id={`${id}-tip`} label={about ?? `About ${label}`}>
            {description}
          </InfoTip>
        ) : null}
      </span>
      <Switch
        aria-describedby={description ? `${id}-tip` : undefined}
        checked={checked}
        disabled={disabled}
        id={id}
        onChange={(event) => onChange(event.target.checked)}
      />
    </div>
  );
}

/** A destructive action that asks once more in place: the first tap arms it. */
export function ConfirmButton({
  label,
  confirmLabel,
  subject,
  disabled,
  onConfirm,
}: {
  label: string;
  confirmLabel: string;
  /** Names what the action applies to when several of these share a screen. */
  subject?: string;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 3000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  return (
    <button
      aria-label={subject ? `${armed ? confirmLabel : label} ${subject}` : undefined}
      className={`button button-small ${armed ? "button-danger" : "button-secondary"}`}
      data-haptic={armed ? "light" : "warning"}
      disabled={disabled}
      onClick={() => {
        setArmed(!armed);
        if (armed) onConfirm();
      }}
      type="button"
    >
      {armed ? confirmLabel : label}
    </button>
  );
}
