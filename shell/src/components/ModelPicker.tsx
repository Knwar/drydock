// A model from a provider's own list, searchable (OpenRouter lists hundreds):
// type to narrow it, pick one; empty is "none chosen". Saved on pick, on Enter
// or when it loses focus.
import { useEffect, useId, useState } from 'react';

export function ModelPicker({ models, value, onPick, placeholder, label, disabled }: { models: { value: string; name: string }[] | null; value: string; onPick: (model: string) => void; placeholder: string; label: string; disabled?: boolean }) {
  const [text, setText] = useState(value);
  const list = useId();
  useEffect(() => setText(value), [value]);
  const commit = (v: string) => v.trim() !== value && onPick(v.trim());
  return (
    <>
      <input
        className="input"
        list={list}
        value={text}
        placeholder={placeholder}
        aria-label={label}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          // a pick from the list is saved at once
          if (models?.some((m) => m.value === e.target.value)) commit(e.target.value);
        }}
        onBlur={() => commit(text)}
        onKeyDown={(e) => e.key === 'Enter' && commit(text)}
      />
      <datalist id={list}>{models?.filter((m) => m.value !== 'default').map((m) => <option key={m.value} value={m.value}>{m.name}</option>)}</datalist>
    </>
  );
}
