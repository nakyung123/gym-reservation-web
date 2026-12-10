"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import jsQR from "jsqr";
import {
  submitAdminCheckin,
  type AdminCheckinInput,
  type AdminCheckinResult,
} from "@/lib/admin/admin-checkin-client";
import {
  CHECKIN_CODE_LENGTH,
  isCheckinCode,
  looksLikeCheckinToken,
  normalizeCheckinCode,
} from "@/lib/checkin-rules";
import {
  ADMIN_CONTROL_CLASS,
  ADMIN_FIELD_LABEL_CLASS,
  AdminPanel,
} from "@/components/admin/admin-ui";
import { AdminButtonSpinner } from "@/components/admin/admin-async-state";
import { Button } from "@/components/ui/app-button";

// 현장 체크인 화면.
// 직원 폰·태블릿 카메라로 고객 QR을 스캔하거나, 고객이 불러 주는 6자리 코드를 입력해 체크인한다.
// 판정(서명·만료·체크인 시간·예약 상태)은 모두 서버(/api/admin/checkin)가 한다. 이 화면은 결과만 보여준다.

// 디코딩 간격. 매 프레임 돌리면 저사양 기기에서 화면이 버벅인다.
const SCAN_INTERVAL_MS = 200;
// 결과를 보여준 뒤 다음 스캔을 시작하기까지의 시간.
const RESUME_AFTER_MS = 2_500;
const HISTORY_LIMIT = 10;

type CameraState =
  | { status: "off" }
  | { status: "starting" }
  | { status: "on" }
  | { status: "error"; message: string };

type HistoryItem = { id: number; at: Date; result: AdminCheckinResult };

function cameraErrorMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "카메라 권한이 거부되었습니다. 브라우저 주소창의 사이트 설정에서 카메라를 허용한 뒤 다시 켜 주세요. 그동안은 코드 입력으로 체크인할 수 있습니다.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "사용할 수 있는 카메라가 없습니다. 코드 입력으로 체크인해 주세요.";
  }
  if (name === "NotReadableError") {
    return "다른 앱이 카메라를 쓰고 있어 켤 수 없습니다. 다른 앱을 닫고 다시 켜 주세요.";
  }
  return "카메라를 켜지 못했습니다. 코드 입력으로 체크인해 주세요.";
}

const resultTone: Record<"success" | "warning" | "error", string> = {
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
  error: "border-error/30 bg-error/10 text-error",
};

function toneOf(result: AdminCheckinResult): keyof typeof resultTone {
  if (result.ok) return result.status === "checked-in" ? "success" : "warning";
  return "error";
}

function titleOf(result: AdminCheckinResult): string {
  if (result.ok) {
    return result.status === "checked-in" ? "체크인 완료" : "이미 체크인된 예약";
  }
  return "체크인 불가";
}

function ResultCard({ result }: { result: AdminCheckinResult }) {
  const r = result.reservation;
  return (
    <div
      role="status"
      aria-live="assertive"
      className={`rounded-xl border px-4 py-4 ${resultTone[toneOf(result)]}`}
    >
      <p className="text-[18px] font-extrabold">{titleOf(result)}</p>
      <p className="mt-1 text-[13.5px] font-semibold">{result.message}</p>
      {r ? (
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13.5px] text-foreground">
          <dt className="text-muted">시설</dt>
          <dd className="font-semibold">{result.gymName ?? r.gymId}</dd>
          <dt className="text-muted">종목</dt>
          <dd className="font-semibold">{r.sport}</dd>
          <dt className="text-muted">일시</dt>
          <dd className="font-semibold">
            {r.date} {r.time}
          </dd>
          <dt className="text-muted">예약번호</dt>
          <dd className="font-mono text-[12.5px]">{r.id.slice(0, 8)}</dd>
        </dl>
      ) : null}
    </div>
  );
}

export function AdminCheckinView() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const loopRef = useRef<number | null>(null);
  const resumeRef = useRef<number | null>(null);
  // 결과를 보여주는 동안·요청 중에는 스캔을 멈춘다(같은 QR 연속 전송 방지).
  const pausedRef = useRef(false);
  const historyIdRef = useRef(0);

  const [camera, setCamera] = useState<CameraState>({ status: "off" });
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<AdminCheckinResult | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);

  const submit = useCallback(async (input: AdminCheckinInput) => {
    pausedRef.current = true;
    setPending(true);
    let next: AdminCheckinResult;
    try {
      next = await submitAdminCheckin(input);
    } catch {
      next = {
        ok: false,
        status: "error",
        message: "체크인 요청이 중단되었습니다. 다시 시도해 주세요.",
        reservation: null,
        gymName: null,
      };
    }
    setPending(false);
    setResult(next);
    historyIdRef.current += 1;
    setHistory((prev) =>
      [{ id: historyIdRef.current, at: new Date(), result: next }, ...prev].slice(
        0,
        HISTORY_LIMIT,
      ),
    );
    try {
      navigator.vibrate?.(next.ok && next.status === "checked-in" ? 120 : [80, 60, 80]);
    } catch {
      // 진동은 보조 신호라 지원하지 않아도 된다.
    }
    if (resumeRef.current !== null) window.clearTimeout(resumeRef.current);
    resumeRef.current = window.setTimeout(() => {
      pausedRef.current = false;
    }, RESUME_AFTER_MS);
    return next;
  }, []);

  const stopCamera = useCallback(() => {
    if (loopRef.current !== null) window.clearInterval(loopRef.current);
    loopRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const scanFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (pausedRef.current || !video || !canvas) return;
    if (video.readyState < video.HAVE_ENOUGH_DATA || video.videoWidth === 0) return;

    // 큰 해상도는 줄여서 디코딩한다(QR 인식에는 640px 정도면 충분하다).
    const scale = Math.min(1, 640 / video.videoWidth);
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.drawImage(video, 0, 0, width, height);
    const found = jsQR(context.getImageData(0, 0, width, height).data, width, height, {
      inversionAttempts: "dontInvert",
    });
    if (!found?.data) return;

    const text = found.data.trim();
    if (!looksLikeCheckinToken(text)) {
      pausedRef.current = true;
      setResult({
        ok: false,
        status: "invalid",
        message: "체크인 QR이 아닙니다. 고객 마이페이지의 QR 체크인 화면을 스캔해 주세요.",
        reservation: null,
        gymName: null,
      });
      if (resumeRef.current !== null) window.clearTimeout(resumeRef.current);
      resumeRef.current = window.setTimeout(() => {
        pausedRef.current = false;
      }, RESUME_AFTER_MS);
      return;
    }
    void submit({ token: text });
  }, [submit]);

  const startCamera = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamera({
        status: "error",
        message: "이 브라우저는 카메라를 지원하지 않습니다(HTTPS 주소인지 확인해 주세요). 코드 입력으로 체크인해 주세요.",
      });
      return;
    }
    setCamera({ status: "starting" });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
      }
      pausedRef.current = false;
      if (loopRef.current !== null) window.clearInterval(loopRef.current);
      loopRef.current = window.setInterval(scanFrame, SCAN_INTERVAL_MS);
      setCamera({ status: "on" });
    } catch (error) {
      stopCamera();
      setCamera({ status: "error", message: cameraErrorMessage(error) });
    }
  }, [scanFrame, stopCamera]);

  // 화면을 떠나면 카메라를 끈다.
  useEffect(() => {
    return () => {
      stopCamera();
      if (resumeRef.current !== null) window.clearTimeout(resumeRef.current);
    };
  }, [stopCamera]);

  const onSubmitCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = normalizeCheckinCode(code);
    if (!isCheckinCode(normalized)) {
      setCodeError(`숫자 ${CHECKIN_CODE_LENGTH}자리를 입력해 주세요.`);
      return;
    }
    setCodeError(null);
    const next = await submit({ code: normalized });
    if (next.ok) setCode("");
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
      <div className="grid gap-4">
        <AdminPanel
          title="QR 스캔"
          description="고객의 체크인 QR을 카메라에 비춰 주세요. 이용 시작 30분 전부터 종료 시각까지 체크인할 수 있습니다."
          actions={
            camera.status === "on" ? (
              <Button
                variant="outline"
                size="console"
                onClick={() => {
                  stopCamera();
                  setCamera({ status: "off" });
                }}
              >
                카메라 끄기
              </Button>
            ) : (
              <Button
                size="console"
                onClick={() => void startCamera()}
                disabled={camera.status === "starting"}
              >
                {camera.status === "starting" ? <AdminButtonSpinner /> : null}
                카메라 켜기
              </Button>
            )
          }
        >
          <div className="relative mx-auto aspect-[4/3] w-full max-w-[560px] overflow-hidden rounded-xl bg-slate-900">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`h-full w-full object-cover ${camera.status === "on" ? "" : "invisible"}`}
            />
            {camera.status === "on" ? (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-[18%] rounded-2xl border-4 border-white/80"
              />
            ) : (
              <div className="absolute inset-0 grid place-items-center px-6 text-center text-[13.5px] text-white/80">
                {camera.status === "error"
                  ? "카메라를 쓸 수 없습니다."
                  : camera.status === "starting"
                    ? "카메라를 켜는 중입니다…"
                    : "‘카메라 켜기’를 누르면 스캔을 시작합니다."}
              </div>
            )}
            {pending ? (
              <div className="absolute inset-0 grid place-items-center bg-black/40 text-[14px] font-bold text-white">
                확인 중…
              </div>
            ) : null}
          </div>
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
          {camera.status === "error" ? (
            <p role="alert" className="mt-3 text-[13px] font-semibold text-error">
              {camera.message}
            </p>
          ) : null}
        </AdminPanel>

        <AdminPanel
          title="코드로 체크인"
          description="카메라 인식이 안 되면 고객 QR 아래의 6자리 확인 코드를 입력하세요. 코드는 30초마다 바뀝니다."
        >
          <form onSubmit={onSubmitCode} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className={ADMIN_FIELD_LABEL_CLASS}>확인 코드</span>
              <input
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                  setCodeError(null);
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={CHECKIN_CODE_LENGTH + 2}
                placeholder="123 456"
                aria-invalid={codeError ? true : undefined}
                className={`${ADMIN_CONTROL_CLASS} w-40 font-mono tracking-[0.15em]`}
              />
            </label>
            <Button type="submit" size="console" disabled={pending}>
              {pending ? <AdminButtonSpinner /> : null}
              체크인
            </Button>
          </form>
          {codeError ? (
            <p role="alert" className="mt-2 text-[12.5px] font-semibold text-error">
              {codeError}
            </p>
          ) : null}
        </AdminPanel>
      </div>

      <div className="grid content-start gap-4">
        <AdminPanel title="결과">
          {result ? (
            <ResultCard result={result} />
          ) : (
            <p className="text-[13px] text-muted">아직 체크인한 내역이 없습니다.</p>
          )}
        </AdminPanel>

        <AdminPanel title="최근 처리" description="이 화면을 연 뒤의 기록입니다(새로고침하면 사라집니다).">
          {history.length === 0 ? (
            <p className="text-[13px] text-muted">기록이 없습니다.</p>
          ) : (
            <ul className="divide-y divide-line">
              {history.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2 text-[13px]">
                  <span className="font-mono text-muted">
                    {item.at.toLocaleTimeString("ko-KR", { hour12: false })}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    {item.result.reservation
                      ? `${item.result.gymName ?? item.result.reservation.gymId} · ${item.result.reservation.sport} ${item.result.reservation.time}`
                      : item.result.message}
                  </span>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[11.5px] font-bold ${resultTone[toneOf(item.result)]}`}
                  >
                    {titleOf(item.result)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </AdminPanel>
      </div>
    </div>
  );
}
