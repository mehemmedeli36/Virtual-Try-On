"use client";

import { useRef, useState } from "react";
import { uploadImage, type UploadedImage } from "../client-api";

interface Props {
  kind: "person" | "garment";
  title: string;
  hint: string;
  value: UploadedImage | null;
  onChange: (image: UploadedImage | null) => void;
}

export function ImagePicker({ kind, title, hint, value, onChange }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      onChange(await uploadImage(file, kind));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      onChange(null);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="picker">
      <div className="picker-title">{title}</div>
      <div
        className={`dropzone${dragOver ? " over" : ""}${value ? " filled" : ""}`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void handleFile(e.dataTransfer.files[0]);
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") inputRef.current?.click();
        }}
      >
        {busy ? (
          <span className="muted">Yüklənir…</span>
        ) : value ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={value.url} alt={title} />
        ) : (
          <span className="muted">
            Şəkli bura atın və ya klikləyin
            <br />
            <small>{hint}</small>
          </span>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(e) => void handleFile(e.target.files?.[0])}
      />
      {value && (
        <button className="link" type="button" onClick={() => onChange(null)}>
          Dəyiş
        </button>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
