"use client";

import { useEffect, useState } from "react";
import { CATEGORY_LABELS, CRITERIA, CRITERIA_LABELS } from "@/lib/domain";
import { formatDuration, formatPercent, formatScore, formatUsd, STATUS_LABELS } from "@/lib/format";
import { fetchStats, fetchTryOns, type ProviderStatsDto, type TryOnDto } from "../client-api";
import type { OverallStats } from "@/lib/services/stats";

export default function ResultsPage() {
  const [stats, setStats] = useState<{ overall: OverallStats; providers: ProviderStatsDto[] } | null>(null);
  const [tryons, setTryons] = useState<TryOnDto[]>([]);
  const [provider, setProvider] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchStats()
      .then(setStats)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    fetchTryOns({ providerId: provider || undefined })
      .then(setTryons)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [provider]);

  return (
    <main>
      <h1>Nəticələr</h1>
      {error && <div className="error">{error}</div>}

      {stats && (
        <>
          <p className="muted">
            Cəmi {stats.overall.total} sınaq · {stats.overall.completed} uğurlu · {stats.overall.failed} xəta ·{" "}
            {stats.overall.rated} qiymətləndirilib · xərc {formatUsd(stats.overall.totalCostUsd)}
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Orta qiymət</th>
                  {CRITERIA.map((c) => (
                    <th key={c} title={CRITERIA_LABELS[c]}>
                      {CRITERIA_LABELS[c].split(" (")[0]}
                    </th>
                  ))}
                  <th>Uğur</th>
                  <th>Orta vaxt</th>
                  <th>Median vaxt</th>
                  <th>Sınaq</th>
                  <th>Qiymətləndirilib</th>
                  <th>Xərc</th>
                </tr>
              </thead>
              <tbody>
                {stats.providers.map((s) => (
                  <tr key={s.providerId}>
                    <td>
                      <b>{s.providerLabel}</b>
                    </td>
                    <td className="score">{formatScore(s.avgOverall)}</td>
                    {CRITERIA.map((c) => (
                      <td key={c}>{formatScore(s.avgCriteria[c])}</td>
                    ))}
                    <td>{formatPercent(s.successRate)}</td>
                    <td>{formatDuration(s.avgDurationMs)}</td>
                    <td>{formatDuration(s.medianDurationMs)}</td>
                    <td>{s.total}</td>
                    <td>{s.rated}</td>
                    <td>{formatUsd(s.totalCostUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h2>Bütün sınaqlar</h2>
      <label>
        Model:{" "}
        <select value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="">Hamısı</option>
          {stats?.providers.map((s) => (
            <option key={s.providerId} value={s.providerId}>
              {s.providerLabel}
            </option>
          ))}
        </select>
      </label>

      <div className="history">
        {tryons.length === 0 && <p className="muted">Hələ sınaq yoxdur.</p>}
        {tryons.map((t) => (
          <div className="history-row" key={t.id}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={t.personImageUrl} alt="Şəxs" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={t.garmentImageUrl} alt="Geyim" />
            {t.resultImageUrl ? (
              <a href={t.resultImageUrl} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={t.resultImageUrl} alt="Nəticə" />
              </a>
            ) : (
              <div className="placeholder">{STATUS_LABELS[t.status]}</div>
            )}
            <div className="history-info">
              <b>{t.providerLabel}</b> · {CATEGORY_LABELS[t.category]}
              <br />
              <span className="muted">
                {new Date(t.createdAt).toLocaleString("az-AZ")} · {formatDuration(t.durationMs)} ·{" "}
                {formatUsd(t.costUsd)}
              </span>
              <br />
              {t.rating ? (
                <>
                  Qiymət: <b>{t.rating.overall}/5</b>
                  {t.rating.note && <span className="muted"> — {t.rating.note}</span>}
                </>
              ) : t.status === "failed" ? (
                <span className="error">{t.error}</span>
              ) : (
                <span className="muted">Qiymətləndirilməyib</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}
