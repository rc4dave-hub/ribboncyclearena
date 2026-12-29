import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import QRCode from "qrcode";
import { absorbText, createAssembler } from "@/game/lan";

export function QrCycle({ parts }: { parts: string[] }) {
  const [urls, setUrls] = useState<string[]>([]);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    let cancel = false;
    setIndex(0);
    void Promise.all(
      parts.map((part) =>
        QRCode.toDataURL(part, {
          margin: 1,
          width: 420,
          errorCorrectionLevel: "L",
          color: { dark: "#07090e", light: "#f4fbff" },
        }),
      ),
    ).then((list) => {
      if (!cancel) setUrls(list);
    });
    return () => {
      cancel = true;
    };
  }, [parts]);

  useEffect(() => {
    if (parts.length < 2) return;
    const id = window.setInterval(() => setIndex((n) => (n + 1) % parts.length), 1400);
    return () => window.clearInterval(id);
  }, [parts.length]);

  const src = urls[index] ?? urls[0];
  return (
    <div className="flex flex-col items-center gap-2">
      {src ? <img src={src} alt="Pairing code" className="w-full max-w-xs rounded-xl bg-fg" /> : null}
      {parts.length > 1 ? (
        <p className="font-display text-xs tracking-widest text-muted tabular-nums">
          CODE {index + 1} / {parts.length}
        </p>
      ) : (
        <p className="text-xs text-muted">Hold the code up to the other phone</p>
      )}
    </div>
  );
}

export function QrScan({ onPayload }: { onPayload: (packed: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const onPayloadRef = useRef(onPayload);
  onPayloadRef.current = onPayload;
  const [error, setError] = useState("");

  useEffect(() => {
    let stop = false;
    let stream: MediaStream | null = null;
    const asm = createAssembler();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let raf = 0;
    let last = 0;

    const tick = (now: number) => {
      if (stop) return;
      raf = requestAnimationFrame(tick);
      if (now - last < 90) return;
      last = now;
      const video = videoRef.current;
      if (!video || !ctx || video.readyState < 2) return;
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (w < 2 || h < 2) return;
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(video, 0, 0, w, h);
      const image = ctx.getImageData(0, 0, w, h);
      const hit = jsQR(image.data, w, h);
      if (!hit?.data) return;
      const full = absorbText(asm, hit.data);
      if (!full) return;
      stop = true;
      onPayloadRef.current(full);
    };

    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
      .then((next) => {
        if (stop) {
          next.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = next;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = next;
        return video.play();
      })
      .then(() => {
        if (!stop) raf = requestAnimationFrame(tick);
      })
      .catch(() => {
        if (!stop) setError("Camera blocked. Paste the code instead.");
      });

    return () => {
      stop = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return (
    <div className="flex flex-col gap-2">
      <video ref={videoRef} muted playsInline className="h-64 w-full rounded-xl bg-bg object-cover" />
      {error ? <p className="text-center text-sm text-p1">{error}</p> : null}
    </div>
  );
}

export function PasteCode({ label, onPayload }: { label: string; onPayload: (packed: string) => void }) {
  const [text, setText] = useState("");
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const full = absorbText(createAssembler(), text);
        if (full) onPayload(full);
      }}
    >
      <textarea
        value={text}
        rows={3}
        placeholder="Or paste the code"
        aria-label={label}
        className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-fg"
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className="h-11 rounded-xl border border-border bg-surface-2 text-sm text-fg">
        {label}
      </button>
    </form>
  );
}
