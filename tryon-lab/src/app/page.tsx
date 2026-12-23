"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CATEGORIES, CATEGORY_LABELS, type Category } from "@/lib/domain";
import { formatUsd, sumCost } from "@/lib/format";
import type { ProviderInfo } from "@/lib/providers/types";
import {
  fetchProviders,
  fetchTryOnsByIds,
  startTryOns,
  type TryOnDto,
  type UploadedImage,
} from "./client-api";
import { ImagePicker } from "./components/ImagePicker";
import { ResultCard } from "./components/ResultCard";

const POLL_MS = 2000;

export default function BenchPage() {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [person, setPerson] = useState<UploadedImage | null>(null);
  const [garment, setGarment] = useState<UploadedImage | null>(null);
  const [category, setCategory] = useState<Category>("top");
  const [selected, setSelected] = useState<string[]>([]);
  const [tryons, setTryons] = useState<TryOnDto[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchProviders()
      .then((list) => {
        setProviders(list);
        // Pre-select the free real models; paid ones are opt-in so nothing is spent by accident.
        const free = list.filter((p) => !p.isMock && p.estimatedCostUsd === 0).map((p) => p.id);
        setSelected(free.length > 0 ? free : list.filter((p) => p.isMock).map((p) => p.id));
      })
      .catch((e) => setProvidersError(e instanceof Error ? e.message : String(e)));
  }, []);

  const available = useMemo(
    () => providers.filter((p) => p.supportedCategories.includes(category)),
    [providers, category],
  );
  const chosen = available.filter((p) => selected.includes(p.id));
  const estimatedCost = sumCost(chosen.map((p) => p.estimatedCostUsd));
  const hasRealProviders = providers.some((p) => !p.isMock);
  const hasPaidProviders = providers.some((p) => p.estimatedCostUsd > 0);
  const hasFreeProviders = providers.some((p) => !p.isMock && p.estimatedCostUsd === 0);
  const running = tryons.some((t) => t.status === "pending" || t.status === "processing");
  const canStart = Boolean(person && garment && chosen.length > 0 && !starting);

  // Poll while something is still running.
  useEffect(() => {
    if (!running) return;
    const ids = tryons.map((t) => t.id);
    const timer = setInterval(() => {
      fetchTryOnsByIds(ids)
        .then((fresh) => {
          const byId = new Map(fresh.map((t) => [t.id, t]));
          // Keep local rating edits: only replace cards whose server copy changed status.
          setTryons((prev) => prev.map((t) => byId.get(t.id) ?? t));
        })
        .catch(() => {
          /* transient network error: try again on the next tick */
        });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, tryons]);

  async function start() {
    if (!person || !garment) return;
    setError(null);
    setStarting(true);
    try {
      const res = await startTryOns({
        personImageId: person.id,
        garmentImageId: garment.id,
        category,
        providerIds: chosen.map((p) => p.id),
      });
      setTryons(res.tryons);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  }

  const updateOne = useCallback((t: TryOnDto) => {
    setTryons((prev) => prev.map((p) => (p.id === t.id ? t : p)));
  }, []);

  function toggle(id: string) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  return (
    <main>
      <h1>Geyim sınağı</h1>
      <p className="muted">
        Öz şəklinizi və geyimin şəklini yükləyin, AI-ları seçin və nəticələri yan-yana müqayisə edin.
      </p>

      {!hasRealProviders && providers.length > 0 && (
        <div className="notice">
          Yalnız <b>Mock</b> provayder aktivdir (real AI deyil). Pulsuz modellər üçün <code>ENABLE_HF_SPACES=true</code>,
          pullu modellər üçün <code>FAL_KEY</code> təyin edib serveri yenidən başladın.
        </div>
      )}
      {hasFreeProviders && (
        <div className="notice">
          <b>(pulsuz)</b> modellər Hugging Face-in pulsuz GPU-larında işləyir: növbə ola bilər, bir sınaq 1–3 dəqiqə çəkə bilər,
          gündəlik limit bitəndə xəta verə bilər. <code>HF_TOKEN</code> əlavə etsəniz, limit artır.
          {!hasPaidProviders && " Pullu fal.ai modelləri söndürülüb (FAL_KEY yoxdur)."}
        </div>
      )}
      {providersError && <div className="error">{providersError}</div>}

      <section className="inputs">
        <ImagePicker
          kind="person"
          title="1. Öz şəkliniz"
          hint="Bütün bədən, düz dayanmış, yaxşı işıqda"
          value={person}
          onChange={setPerson}
        />
        <ImagePicker
          kind="garment"
          title="2. Geyimin şəkli"
          hint="Mağaza şəkli, yerə sərilmiş və ya manekendə"
          value={garment}
          onChange={setGarment}
        />
        <div className="options">
          <div className="picker-title">3. Kateqoriya</div>
          <div className="segmented">
            {CATEGORIES.map((c) => (
              <label key={c} className={category === c ? "active" : ""}>
                <input type="radio" name="category" checked={category === c} onChange={() => setCategory(c)} />
                {CATEGORY_LABELS[c]}
              </label>
            ))}
          </div>

          <div className="picker-title">4. AI modelləri</div>
          <div className="providers">
            {available.map((p) => (
              <label key={p.id} className="provider" title={p.description}>
                <input type="checkbox" checked={selected.includes(p.id)} onChange={() => toggle(p.id)} />
                <span>
                  <b>{p.label}</b> <span className="muted">~{formatUsd(p.estimatedCostUsd)}</span>
                  <br />
                  <small className="muted">{p.description}</small>
                </span>
              </label>
            ))}
          </div>

          <button className="primary" type="button" disabled={!canStart} onClick={start}>
            {starting ? "Göndərilir…" : `Sına (${chosen.length} model, ~${formatUsd(estimatedCost)})`}
          </button>
          {error && <div className="error">{error}</div>}
        </div>
      </section>

      {tryons.length > 0 && (
        <section>
          <h2>Nəticələr</h2>
          <div className="grid">
            {tryons.map((t) => (
              <ResultCard key={t.id} tryon={t} onUpdate={updateOne} />
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
