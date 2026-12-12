'use client';
import { useState } from 'react';

export interface VariableView {
  key: string;
  label: string;
  type:
    | 'text'
    | 'long_text'
    | 'number'
    | 'currency'
    | 'date'
    | 'email'
    | 'phone'
    | 'dropdown'
    | 'checkbox'
    | 'address';
  required: boolean;
  placeholder?: string;
  defaultValue?: string;
  options?: string[];
}

const input = 'h-10 rounded-lg border border-border bg-white px-3 text-sm font-normal';
const label = 'flex flex-col gap-1 text-sm font-medium text-heading';

/**
 * Typed inputs for a template's fill-in values, named var_<key>. The server validates again;
 * these only help people get it right first time.
 */
export function VariableInputs({
  variables,
  currencySymbol = '$',
}: {
  variables: VariableView[];
  currencySymbol?: string;
}) {
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  if (!variables.length) return null;
  return (
    <fieldset className="rounded-xl border border-border p-3">
      <legend className="px-1 text-sm font-semibold text-heading">Document details</legend>
      <p className="mb-3 text-xs text-slate-text">
        These are printed on your copy of the document. The template itself is not changed.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {variables.map((v) => {
          const name = `var_${v.key}`;
          const common = {
            name,
            required: v.required,
            defaultValue: v.defaultValue,
            placeholder: v.placeholder,
            onBlur: () => setTouched((t) => ({ ...t, [v.key]: true })),
            'aria-describedby': `${name}-hint`,
            className: `${input} ${touched[v.key] ? 'invalid:border-error' : ''}`,
          };
          const wide = v.type === 'long_text' || v.type === 'address';
          return (
            <label key={v.key} className={`${label} ${wide ? 'sm:col-span-2' : ''}`}>
              <span>
                {v.label}
                {v.required ? (
                  <span aria-hidden> *</span>
                ) : (
                  <span className="font-normal text-slate-text"> (optional)</span>
                )}
              </span>
              {v.type === 'long_text' || v.type === 'address' ? (
                <textarea
                  {...common}
                  rows={3}
                  maxLength={600}
                  className={`${common.className} h-auto py-2`}
                />
              ) : v.type === 'dropdown' ? (
                <select {...common}>
                  <option value="">Choose…</option>
                  {v.options?.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              ) : v.type === 'checkbox' ? (
                <span className="flex items-center gap-2 font-normal">
                  <input
                    type="checkbox"
                    name={name}
                    value="true"
                    defaultChecked={v.defaultValue === 'true'}
                    className="size-4"
                  />{' '}
                  Yes
                </span>
              ) : v.type === 'currency' ? (
                <span className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-text">
                    {currencySymbol}
                  </span>
                  <input
                    {...common}
                    inputMode="decimal"
                    pattern="[0-9.,]+"
                    className={`${common.className} w-full pl-7`}
                  />
                </span>
              ) : (
                <input
                  {...common}
                  type={
                    v.type === 'date'
                      ? 'date'
                      : v.type === 'email'
                        ? 'email'
                        : v.type === 'phone'
                          ? 'tel'
                          : v.type === 'number'
                            ? 'number'
                            : 'text'
                  }
                  maxLength={160}
                />
              )}
              <span id={`${name}-hint`} className="sr-only">
                {v.required ? 'Required' : 'Optional'}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
