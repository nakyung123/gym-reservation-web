"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { fetchCheckinCredentials } from "@/lib/checkin-client";
import { KO_WEEKDAYS } from "@/lib/domain-constants";
import { RESERVATION_DURATION_MS, type CheckinCredentials } from "@/lib/checkin-rules";
import { fetchUserProfile } from "@/lib/user-profile-client";
import type { Reservation } from "@/types/domain";

// QR에는 서버가 서명한 체크인 토큰이 들어가고 30초마다 바뀐다(캡처·예약번호만으로는 체크인 불가).
// 갱신에 실패해도 이전 토큰이 만료되기 전까지는 화면을 유지하고, 이 간격으로 다시 시도한다.
const REFRESH_RETRY_MS = 5_000;

function pad(value: number) {
  return String(value).padStart(2, "0");
}

// "2025-03-24 (월) 17:00" 형태로 표기.
function formatDateTime(date: Date) {
  const weekday = KO_WEEKDAYS[date.getDay()];
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )} (${weekday}) ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

type ReservationQrModalProps = {
  reservation: Reservation;
  gymName: string;
  // 예약 인원(price÷단가 역산). 역산 불가 시 null → "—"로 표기.
  people?: number | null;
  onClose: () => void;
};

type QrState =
  | { status: "loading" }
  | {
      status: "ready";
      credentials: CheckinCredentials;
      // 서버 시계 기준 refreshAt·expiresAt을 이 기기 시계로 옮긴 값(ms).
      refreshAtLocal: number;
      expiresAtLocal: number;
      // 갱신 실패 후 이전 QR을 유지하며 재시도 중이면 그 사유.
      refreshError: string | null;
    }
  | { status: "unavailable"; message: string; window?: { opensAt: string; closesAt: string } }
  | { status: "error"; message: string };

// "17:00" 형태(KST 기준 표기는 기기 로컬 시각으로 보여준다).
function formatClock(iso: string) {
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatCode(code: string) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

export function ReservationQrModal({
  reservation,
  gymName,
  people = null,
  onClose,
}: ReservationQrModalProps) {
  const [name, setName] = useState<string | null>(null);
  const [qr, setQr] = useState<QrState>({ status: "loading" });
  // 남은 초 표시를 위해 1초마다 다시 그린다.
  const [nowMs, setNowMs] = useState(() => Date.now());
  // 타이머·비동기 콜백에서 최신 상태를 읽기 위한 사본(렌더 중에는 바꾸지 않는다).
  const qrRef = useRef<QrState>(qr);
  useEffect(() => {
    qrRef.current = qr;
  }, [qr]);
  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // 예약해 둔 다음 갱신이 항상 최신 load를 부르도록 ref로 넘긴다(load가 자기 자신을 참조하지 않게).
  const loadRef = useRef<() => void>(() => {});

  // 이용 시작 시각(로컬). reservation.time은 "HH:MM" 형식.
  const startDate = new Date(`${reservation.date}T${reservation.time}:00`);
  const startMs = startDate.getTime();
  const isValidStart = !Number.isNaN(startMs);
  const endDate = new Date(startMs + RESERVATION_DURATION_MS);

  // 이름은 회원정보에서 조회한다. 실패해도 팝업을 막지 않고 "—"로 둔다.
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    fetchUserProfile(controller.signal)
      .then((result) => {
        if (cancelled) return;
        if (result.ok && result.profile?.name?.trim()) {
          setName(result.profile.name);
        }
      })
      .catch(() => {
        // 조회 실패는 무시(이름만 "—"로 표시). QR 자체는 영향 없음.
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  const schedule = useCallback((run: () => void, delayMs: number) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(run, Math.max(0, delayMs));
  }, []);

  // 토큰을 받아 화면에 반영하고, 다음 주기 시작에 맞춰 다시 받는다.
  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    let result: Awaited<ReturnType<typeof fetchCheckinCredentials>>;
    try {
      result = await fetchCheckinCredentials(reservation.id, controller.signal);
    } catch {
      return; // 화면이 닫히거나 새 요청으로 바뀌어 중단됨
    }
    const receivedAt = Date.now();

    if (result.ok) {
      const { credentials } = result;
      // 서버 시계와 기기 시계의 차이를 없애려고, 서버가 준 시각들의 "간격"만 이 기기 시각에 더한다.
      const issuedAt = Date.parse(credentials.issuedAt);
      const refreshAtLocal = receivedAt + (Date.parse(credentials.refreshAt) - issuedAt);
      const expiresAtLocal = receivedAt + (Date.parse(credentials.expiresAt) - issuedAt);
      setQr({ status: "ready", credentials, refreshAtLocal, expiresAtLocal, refreshError: null });
      schedule(() => loadRef.current(), refreshAtLocal - receivedAt);
      return;
    }

    if (result.kind === "unavailable" || result.kind === "not-found") {
      setQr({ status: "unavailable", message: result.message, window: result.window });
      return;
    }

    // 일시 오류: 아직 유효한 이전 QR이 있으면 유지하고 다시 시도한다. 없으면 오류를 보여준다.
    const previous = qrRef.current;
    if (previous.status === "ready" && previous.expiresAtLocal > receivedAt) {
      setQr({ ...previous, refreshError: result.message });
      schedule(() => loadRef.current(), REFRESH_RETRY_MS);
      return;
    }
    setQr({ status: "error", message: result.message });
  }, [reservation.id, schedule]);

  useEffect(() => {
    loadRef.current = () => void load();
  }, [load]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 외부(토큰 발급 API) 동기화 목적의 의도적 set. use-abortable-fetch와 같은 패턴.
    void load();
    return () => {
      abortRef.current?.abort();
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [load]);

  // 1초마다 남은 시간 표시를 갱신하고, 이전 QR이 만료되면 오류로 바꾼다.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      const current = qrRef.current;
      if (current.status === "ready" && current.expiresAtLocal <= now) {
        setQr({
          status: "error",
          message: current.refreshError ?? "QR이 만료되었습니다. 다시 불러와 주세요.",
        });
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // 다른 앱에 갔다 돌아오면 타이머가 늦게 돌 수 있어 바로 새로 받는다.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  // 스캔을 기다리는 동안 화면이 꺼지지 않게 한다(지원하는 브라우저만).
  // 화면 꺼짐 방지는 편의 기능이라 지원하지 않거나 거부돼도 QR 동작에는 영향이 없다.
  useEffect(() => {
    if (!("wakeLock" in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let released = false;
    const acquire = async () => {
      try {
        sentinel = await navigator.wakeLock.request("screen");
        if (released) void sentinel.release();
      } catch {
        // 지원 안 함·권한 거부·배터리 절약 모드 등
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void acquire();
    };
    void acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      released = true;
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel?.release().catch(() => {});
    };
  }, []);

  // Esc로 닫기.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const secondsToRefresh =
    qr.status === "ready"
      ? Math.max(0, Math.ceil((qr.refreshAtLocal - nowMs) / 1000))
      : 0;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-stretch justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="QR 체크인"
      onClick={onClose}
    >
      {/* 모바일: 화면을 꽉 채우고(rounded 없음) 세로 여백을 균등 분배(justify-evenly).
          데스크톱: 고정 폭 카드. */}
      <div
        className="flex h-full w-full flex-col overflow-y-auto bg-white p-[42px] shadow-xl sm:h-[860px] sm:max-h-[92vh] sm:max-w-[460px] sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[22px] font-bold text-slate-900">QR 체크인</h2>
            <p className="mt-1 text-[16px] text-slate-500">
              이용하려는 체육시설에 QR코드로 체크인하세요.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <svg viewBox="0 0 20 20" className="h-5 w-5" aria-hidden="true">
              <path
                d="M5 5l10 10M15 5L5 15"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        {/* 본문: QR 카드 + 예약 정보. 정보 리스트가 남는 세로 공간을 채워 하단 여백을
            상단 여백(패딩 42px)과 맞춘다. */}
        <div className="flex flex-1 flex-col pt-8">
          {/* QR 카드: 폭 310. 파란 헤더(시설명) + QR(30초마다 교체) + 직원 확인 코드 + 남은 시간. */}
          <div className="mx-auto flex min-h-[310px] w-[310px] max-w-full flex-col overflow-hidden rounded-2xl border border-line shadow-sm">
            <div className="bg-accent px-4 py-3 text-center text-[18px] font-bold text-white">
              {gymName}
            </div>
            <div
              className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-5"
              role="status"
              aria-live="polite"
            >
              {qr.status === "loading" ? (
                <p className="text-[16px] text-slate-500">체크인 QR을 준비하고 있습니다…</p>
              ) : null}

              {qr.status === "ready" ? (
                <>
                  <QRCodeSVG
                    value={qr.credentials.token}
                    level="M"
                    size={185}
                    className="h-auto w-full max-w-[185px]"
                    role="img"
                    aria-label="입장 QR 코드"
                  />
                  {/* 카메라 스캔이 안 될 때 직원이 입력하는 코드. QR과 같은 주기로 바뀐다. */}
                  <p className="text-[15px] text-slate-500">
                    확인 코드{" "}
                    <span className="font-mono text-[20px] font-bold tracking-[0.12em] text-slate-900">
                      {formatCode(qr.credentials.code)}
                    </span>
                  </p>
                  {qr.refreshError ? (
                    <p className="text-center text-[14px] font-semibold text-error">
                      새 QR을 받지 못해 다시 시도 중입니다.
                    </p>
                  ) : (
                    <p className="text-[15px] text-slate-500">
                      <span className="font-mono font-bold tabular-nums text-accent-strong">
                        {secondsToRefresh}초
                      </span>{" "}
                      후 새 QR로 바뀝니다
                    </p>
                  )}
                </>
              ) : null}

              {qr.status === "unavailable" ? (
                <div className="text-center">
                  <p className="text-[17px] font-semibold text-slate-800">{qr.message}</p>
                  {qr.window ? (
                    <p className="mt-2 text-[15px] text-slate-500">
                      체크인 가능 시간 {formatClock(qr.window.opensAt)} ~{" "}
                      {formatClock(qr.window.closesAt)}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {qr.status === "error" ? (
                <div className="text-center">
                  <p className="text-[16px] font-semibold text-error">{qr.message}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setQr({ status: "loading" });
                      void load();
                    }}
                    className="mt-3 rounded-full border border-line px-4 py-2 text-[15px] font-semibold text-slate-700 transition hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    다시 불러오기
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          {/* 예약 정보: 남는 세로 공간을 채워(flex-1) 하단 여백을 상단(패딩 42px)과 맞춘다.
              rows를 균등 분배(justify-between)해 구분선·텍스트 간격 밸런스를 준다. */}
          <dl className="mt-8 flex w-full flex-1 flex-col justify-between">
            <div className="flex items-center justify-between border-b border-slate-100 py-3">
              <dt className="text-[18px] font-semibold text-slate-700">이름</dt>
              <dd className="text-[18px] text-slate-900">{name ?? "—"}</dd>
            </div>
            <div className="flex items-center justify-between border-b border-slate-100 py-3">
              <dt className="text-[18px] font-semibold text-slate-700">종목</dt>
              <dd className="text-[18px] text-slate-900">{reservation.sport}</dd>
            </div>
            <div className="flex items-center justify-between border-b border-slate-100 py-3">
              <dt className="text-[18px] font-semibold text-slate-700">인원</dt>
              <dd className="text-[18px] text-slate-900">
                {people != null ? `${people}명` : "—"}
              </dd>
            </div>
            <div className="flex items-center justify-between border-b border-slate-100 py-3">
              <dt className="text-[18px] font-semibold text-slate-700">
                시작시간
              </dt>
              <dd className="text-[18px] text-slate-900">
                {isValidStart ? formatDateTime(startDate) : "—"}
              </dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt className="text-[18px] font-semibold text-slate-700">
                종료시간
              </dt>
              <dd className="text-[18px] text-slate-900">
                {isValidStart ? formatDateTime(endDate) : "—"}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  );
}
