import type { ComponentChildren, TextareaHTMLAttributes } from 'preact';
import { useEffect, useId, useRef } from 'preact/hooks';
import { t } from '../i18n/index.ts';
import { Icon } from './Icon.tsx';

interface FieldProps {
  label: string;
  hint?: ComponentChildren;
  error?: string | null;
  optional?: boolean;
  children: (ids: { id: string; describedBy: string; invalid: boolean }) => ComponentChildren;
}

function Field({ label, hint, error, optional, children }: FieldProps) {
  const id = useId();
  return (
    <div class={error ? 'field has-error' : 'field'}>
      <label for={id}>
        {label}
        {optional && <span class="optional">{t.value.common.optional}</span>}
      </label>
      <div class="field-body">
        {children({ id, describedBy: `${id}-hint`, invalid: Boolean(error) })}
        <p class="hint" id={`${id}-hint`}>
          {error ? <span class="hint-error">{error}</span> : hint}
        </p>
      </div>
    </div>
  );
}

interface TextProps extends Omit<FieldProps, 'children'> {
  value: string;
  onInput: (value: string) => void;
  type?: 'text' | 'url' | 'password' | 'search';
  placeholder?: string;
  autoComplete?: string;
  autoFocus?: boolean;
  maxLength?: number;
  disabled?: boolean;
}

export function TextField({
  label,
  hint,
  error,
  optional,
  type = 'text',
  value,
  onInput,
  autoFocus,
  ...rest
}: TextProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    // A dialog opens after its fields have been built and then looks for this attribute.
    ref.current!.autofocus = true;
    ref.current!.focus();
  }, [autoFocus]);
  return (
    <Field label={label} hint={hint} error={error} optional={optional}>
      {(ids) => (
        <input
          {...rest}
          ref={ref}
          // Preact types each input type separately and cannot follow a variable.
          type={type as 'text'}
          spellcheck={false}
          id={ids.id}
          aria-describedby={ids.describedBy}
          aria-invalid={ids.invalid}
          value={value}
          onInput={(e) => onInput(e.currentTarget.value)}
        />
      )}
    </Field>
  );
}

interface AreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onInput' | 'value'> {
  value: string;
  onInput: (value: string) => void;
  /** Focus on mount. */
  focus?: boolean;
}

/** Grows with its content. */
export function AutoArea({ value, onInput, focus, ...rest }: AreaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // The height follows the text
  useEffect(() => {
    const area = ref.current!;
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight + 2}px`;
  }, [value]);
  useEffect(() => {
    if (focus) ref.current!.focus();
  }, [focus]);
  return <textarea ref={ref} {...rest} value={value} onInput={(e) => onInput(e.currentTarget.value)} />;
}

export function AreaField({
  label,
  hint,
  error,
  optional,
  ...area
}: Omit<FieldProps, 'children'> & AreaProps) {
  return (
    <Field label={label} hint={hint} error={error} optional={optional}>
      {(ids) => (
        <AutoArea {...area} id={ids.id} aria-describedby={ids.describedBy} aria-invalid={ids.invalid} />
      )}
    </Field>
  );
}

/** One entry per line. The text is kept as typed, so that a new line does not disappear while editing. */
const toLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

export function LinesField({
  value,
  onInput,
  ...rest
}: Omit<FieldProps, 'children'> &
  Omit<AreaProps, 'value' | 'onInput'> & { value: string[]; onInput: (value: string[]) => void }) {
  const typed = useRef(value.join('\n'));
  if (toLines(typed.current).join('\n') !== toLines(value.join('\n')).join('\n')) {
    typed.current = value.join('\n');
  }
  return (
    <AreaField
      rows={3}
      {...rest}
      value={typed.current}
      onInput={(text) => {
        typed.current = text;
        onInput(toLines(text));
      }}
    />
  );
}

export function NumberField({
  value,
  onInput,
  suffix,
  min,
  max,
  ...rest
}: Omit<FieldProps, 'children'> & {
  /** NaN while the field is empty. */
  value: number;
  onInput: (value: number) => void;
  suffix?: string;
  min: number;
  max: number;
}) {
  return (
    <Field {...rest}>
      {(ids) => (
        <span class="number">
          <input
            type="number"
            inputmode="numeric"
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-invalid={ids.invalid}
            min={min}
            max={max}
            step="1"
            value={Number.isNaN(value) ? '' : value}
            onInput={(e) => onInput(e.currentTarget.valueAsNumber)}
          />
          {suffix && <span>{suffix}</span>}
        </span>
      )}
    </Field>
  );
}

export function SelectField({
  value,
  options,
  onChange,
  ...rest
}: Omit<FieldProps, 'children'> & {
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Field {...rest}>
      {(ids) => (
        <select
          id={ids.id}
          aria-describedby={ids.describedBy}
          value={value}
          onChange={(e) => onChange(e.currentTarget.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function Switch({
  label,
  checked,
  onChange,
  bare,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Only the control is visible; the label is for assistive technology. */
  bare?: boolean;
}) {
  return (
    <label class="switch">
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      <span class="switch-track" aria-hidden="true" />
      <span class={bare ? 'sr' : 'switch-label'}>{label}</span>
    </label>
  );
}

export function SwitchField({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: ComponentChildren;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div class="field field-switch">
      <Switch label={label} checked={checked} onChange={onChange} />
      {hint && <p class="hint">{hint}</p>}
    </div>
  );
}

export function Choice<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint?: ComponentChildren;
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div class="field">
      <span class="label" id={id}>
        {label}
      </span>
      <div class="field-body">
        <div class="segmented" role="radiogroup" aria-labelledby={id}>
          {(Object.keys(options) as T[]).map((key) => (
            <label key={key}>
              <input type="radio" name={id} checked={key === value} onChange={() => onChange(key)} />
              <span>{options[key]}</span>
            </label>
          ))}
        </div>
        {hint && <p class="hint">{hint}</p>}
      </div>
    </div>
  );
}

export function SearchField({
  value,
  onInput,
  placeholder,
}: {
  value: string;
  onInput: (value: string) => void;
  placeholder: string;
}) {
  return (
    <div class="search">
      <Icon name="search" size={16} />
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onInput={(e) => onInput(e.currentTarget.value)}
      />
    </div>
  );
}
