"use client";

import { formatDuration, formatUsd, STATUS_LABELS } from "@/lib/format";
import type { TryOnDto } from "../client-api";
import { RatingForm } from "./RatingForm";

export function ResultCard({ tryon, onUpdate }: { tryon: TryOnDto; onUpdate: (t: TryOnDto) => void }) {
  const running = tryon.status === "pending" || tryon.status === "processing";
  return (
    <div className={`card status-${tryon.status}`}>
      <div className="card-head">
        <strong>{tryon.providerLabel}</strong>
        <span className={`badge ${tryon.status}`}>{STATUS_LABELS[tryon.status]}</span>
      </div>
      <div className="card-image">
        {tryon.resultImageUrl ? (
          <a href={tryon.resultImageUrl} target="_blank" rel="noreferrer" title="Böyük ölçüdə aç">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={tryon.resultImageUrl} alt={`${tryon.providerLabel} nəticəsi`} />
          </a>
        ) : running ? (
          <div className="spinner" aria-label="Hazırlanır" />
        ) : (
          <div className="error">{tryon.error ?? "Naməlum xəta"}</div>
        )}
      </div>
      <div className="meta">
        <span>⏱ {formatDuration(tryon.durationMs)}</span>
        <span>💲 {formatUsd(tryon.costUsd)}</span>
      </div>
      {tryon.status === "completed" && <RatingForm tryon={tryon} onSaved={onUpdate} />}
    </div>
  );
}
