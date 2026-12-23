"use client";

import { useState } from "react";
import { CRITERIA, CRITERIA_LABELS, type Criterion } from "@/lib/domain";
import { saveRating, type TryOnDto } from "../client-api";

function Scale({ value, onChange, label }: { value: number | undefined; onChange: (v: number) => void; label: string }) {
  return (
    <div className="scale" role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          className={value !== undefined && n <= value ? "on" : ""}
          onClick={() => onChange(n)}
        >
          {n}
        </button>
      ))}
    </div>
  );
}

export function RatingForm({ tryon, onSaved }: { tryon: TryOnDto; onSaved: (t: TryOnDto) => void }) {
  const [overall, setOverall] = useState<number | undefined>(tryon.rating?.overall);
  const [criteria, setCriteria] = useState<Partial<Record<Criterion, number>>>(tryon.rating?.criteria ?? {});
  const [note, setNote] = useState(tryon.rating?.note ?? "");
  const [showDetails, setShowDetails] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(Boolean(tryon.rating));

  async function save() {
    if (!overall) return setError("Ümumi qiymət seçin.");
    setSaving(true);
    setError(null);
    try {
      onSaved(await saveRating(tryon.id, { overall, criteria, note }));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const touch = () => setSaved(false);

  return (
    <div className="rating">
      <div className="rating-row">
        <span>Ümumi</span>
        <Scale
          label="Ümumi qiymət"
          value={overall}
          onChange={(v) => {
            setOverall(v);
            touch();
          }}
        />
      </div>
      <button type="button" className="link" onClick={() => setShowDetails((s) => !s)}>
        {showDetails ? "Meyarları gizlət" : "Meyarlar üzrə qiymətləndir"}
      </button>
      {showDetails &&
        CRITERIA.map((c) => (
          <div className="rating-row" key={c}>
            <span className="small">{CRITERIA_LABELS[c]}</span>
            <Scale
              label={CRITERIA_LABELS[c]}
              value={criteria[c]}
              onChange={(v) => {
                setCriteria((prev) => ({ ...prev, [c]: v }));
                touch();
              }}
            />
          </div>
        ))}
      <textarea
        placeholder="Qeyd (məs. loqo itib, qol əyri çıxıb)"
        value={note}
        maxLength={2000}
        onChange={(e) => {
          setNote(e.target.value);
          touch();
        }}
      />
      <div className="rating-actions">
        <button type="button" onClick={save} disabled={saving || saved}>
          {saving ? "Saxlanır…" : saved ? "Saxlanıb ✓" : "Qiyməti saxla"}
        </button>
        {error && <span className="error">{error}</span>}
      </div>
    </div>
  );
}
