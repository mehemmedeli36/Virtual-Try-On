"use client";

import { useEffect, useRef, useState } from "react";
import { formatDuration, formatUsd } from "@/lib/format";
import {
  fetchOutfit,
  fetchOutfitInfo,
  startOutfit,
  uploadImage,
  type OutfitDto,
  type OutfitInfo,
  type UploadedImage,
} from "../client-api";
import { ImagePicker } from "../components/ImagePicker";

const POLL_MS = 2000;

export default function OutfitPage() {
  const [info, setInfo] = useState<OutfitInfo | null>(null);
  const [person, setPerson] = useState<UploadedImage | null>(null);
  const [items, setItems] = useState<UploadedImage[]>([]);
  const [uploading, setUploading] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [outfit, setOutfit] = useState<OutfitDto | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchOutfitInfo()
      .then(setInfo)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const maxItems = info?.maxItems ?? 8;
  const running = outfit !== null && (outfit.status === "pending" || outfit.status === "processing");

  useEffect(() => {
    if (!running || !outfit) return;
    const timer = setInterval(() => {
      fetchOutfit(outfit.id)
        .then(setOutfit)
        .catch(() => {
          /* try again on the next tick */
        });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, outfit]);

  async function addFiles(files: FileList | null) {
    if (!files) return;
    setUploadError(null);
    const room = maxItems - items.length;
    const list = Array.from(files).slice(0, Math.max(0, room));
    if (files.length > room) setUploadError(`Ən çox ${maxItems} əşya əlavə etmək olar.`);
    setUploading((n) => n + list.length);
    await Promise.all(
      list.map(async (file) => {
        try {
          const img = await uploadImage(file, "garment");
          setItems((prev) => (prev.length < maxItems ? [...prev, img] : prev));
        } catch (e) {
          setUploadError(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
          setUploading((n) => n - 1);
        }
      }),
    );
    if (inputRef.current) inputRef.current.value = "";
  }

  async function start() {
    if (!person || items.length === 0) return;
    setError(null);
    setStarting(true);
    try {
      setOutfit(await startOutfit({ personImageId: person.id, itemImageIds: items.map((i) => i.id) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  }

  const canStart = Boolean(info?.enabled && person && items.length > 0 && uploading === 0 && !starting && !running);

  return (
    <main>
      <h1>Kombin</h1>
      <p className="muted">
        Öz şəklinizi və istədiyiniz qədər əşyanı (kofta, şalvar, papaq, ayaqqabı…) yükləyin. AI əşyaları tanıyır,
        sizə geyindirir və kombin haqqında məsləhət verir.
      </p>

      {info && !info.enabled && (
        <div className="notice">
          Kombin rejimi söndürülüb: <code>.env</code> faylına <code>GEMINI_API_KEY</code> əlavə edib serveri yenidən
          başladın. Açarı pulsuz <b>aistudio.google.com</b> saytından ala bilərsiniz.
        </div>
      )}
      {info?.enabled && (
        <div className="notice">
          Tanıma və məsləhət: <code>{info.textModel}</code> (pulsuz limit). Geyindirmə sırası:{" "}
          {(info.dressers ?? []).map((d, i) => (
            <span key={d.id}>
              {i > 0 && " → "}
              <code>{d.label}</code>
              {d.free ? " (pulsuz)" : d.costUsd !== null ? ` (~${formatUsd(d.costUsd)})` : ""}
            </span>
          ))}
          . Biri alınmasa, növbəti yoxlanılır. Pulsuz model Hugging Face-də işləyir: 1–3 dəqiqə çəkə bilər.
        </div>
      )}

      <section className="outfit-inputs">
        <ImagePicker
          kind="person"
          title="1. Öz şəkliniz"
          hint="Bütün bədən, düz dayanmış, yaxşı işıqda"
          value={person}
          onChange={setPerson}
        />
        <div>
          <div className="picker-title">
            2. Əşyalar ({items.length}/{maxItems})
          </div>
          <div className="item-grid">
            {items.map((item) => (
              <div className="item-tile" key={item.id}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={item.url} alt="Əşya" />
                <button
                  type="button"
                  className="remove"
                  aria-label="Sil"
                  onClick={() => setItems((prev) => prev.filter((p) => p.id !== item.id))}
                >
                  ×
                </button>
              </div>
            ))}
            {items.length < maxItems && (
              <button type="button" className="item-tile add" onClick={() => inputRef.current?.click()}>
                {uploading > 0 ? "Yüklənir…" : "+ Əşya əlavə et"}
              </button>
            )}
          </div>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            hidden
            onChange={(e) => void addFiles(e.target.files)}
          />
          <small className="muted">Hər şəkildə bir əşya olsun, ən yaxşısı ağ fonda mağaza şəkli.</small>
          {uploadError && <div className="error">{uploadError}</div>}

          <button className="primary" type="button" disabled={!canStart} onClick={start}>
            {starting ? "Göndərilir…" : running ? "Hazırlanır…" : "Kombini yarat"}
          </button>
          {error && <div className="error">{error}</div>}
        </div>
      </section>

      {outfit && <OutfitResult outfit={outfit} />}
    </main>
  );
}

function OutfitResult({ outfit }: { outfit: OutfitDto }) {
  const running = outfit.status === "pending" || outfit.status === "processing";
  return (
    <section>
      <h2>
        Nəticə <span className={`badge ${outfit.status}`}>{outfit.stageLabel}</span>
      </h2>
      {outfit.error && <div className="error">{outfit.error}</div>}

      <div className="outfit-result">
        <div className="card">
          <strong>Geyindirilmiş şəkil</strong>
          <div className="card-image">
            {outfit.resultImageUrl ? (
              <a href={outfit.resultImageUrl} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={outfit.resultImageUrl} alt="Kombin nəticəsi" />
              </a>
            ) : outfit.dressError ? (
              <div className="error">{outfit.dressError}</div>
            ) : running ? (
              <div className="spinner" aria-label="Hazırlanır" />
            ) : (
              <span className="muted">—</span>
            )}
          </div>
          {outfit.resultImageUrl && outfit.imageModel && <div className="small muted">Model: {outfit.imageModel}</div>}
          {outfit.resultImageUrl && outfit.dressError && <div className="small muted">{outfit.dressError}</div>}
          <div className="meta">
            <span>⏱ {formatDuration(outfit.durationMs)}</span>
            <span>💲 {formatUsd(outfit.costUsd)}</span>
          </div>
        </div>

        <div className="outfit-side">
          <div className="card">
            <strong>AI-ın tanıdığı əşyalar</strong>
            <ul className="recognized">
              {outfit.items.map((item) => (
                <li key={item.imageId}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={item.imageUrl} alt="" />
                  <div>
                    {item.name ? (
                      <>
                        <b>{item.name}</b>
                        <br />
                        <span className="muted small">
                          {item.typeLabel} · {item.color}
                          {item.isClothing === false && " · geyim deyil"}
                        </span>
                      </>
                    ) : (
                      <span className="muted small">{running ? "Tanınır…" : "Tanınmadı"}</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="card">
            <strong>Stilist məsləhəti</strong>
            {outfit.advice ? (
              <div className="advice">
                <div className="score">{outfit.advice.score}/10</div>
                <p>{outfit.advice.summary}</p>
                {outfit.advice.good.length > 0 && (
                  <>
                    <div className="small muted">Yaxşı tərəflər</div>
                    <ul>
                      {outfit.advice.good.map((g, i) => (
                        <li key={i}>✓ {g}</li>
                      ))}
                    </ul>
                  </>
                )}
                {outfit.advice.improve.length > 0 && (
                  <>
                    <div className="small muted">Təkliflər</div>
                    <ul>
                      {outfit.advice.improve.map((g, i) => (
                        <li key={i}>→ {g}</li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            ) : outfit.adviceError ? (
              <div className="error">{outfit.adviceError}</div>
            ) : (
              <span className="muted small">{running ? "Hazırlanır…" : "—"}</span>
            )}
          </div>

          {outfit.prompt && (
            <details className="card">
              <summary>Şəkil modelinə göndərilən tapşırıq ({outfit.imageModel})</summary>
              <pre className="prompt">{outfit.prompt}</pre>
            </details>
          )}
        </div>
      </div>
    </section>
  );
}
