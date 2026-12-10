import "server-only";

// 고객 메일 발송(Resend HTTP API). SDK 없이 fetch 한 번으로 보낸다.
//
// 환경변수(모두 서버 전용, NEXT_PUBLIC_ 금지)
// - RESEND_API_KEY: 없으면 메일 기능 전체가 꺼진다(발송하지 않고 { status: "disabled" }).
// - EMAIL_FROM: 보내는 주소. 기본값은 Resend 테스트 주소(onboarding@resend.dev).
//   테스트 주소는 Resend 가입 본인 주소로만 보낼 수 있다. 도메인을 인증하면 그 도메인 주소로 바꾼다.
// - EMAIL_REDIRECT_TO: 설정하면 모든 메일을 이 주소로 돌려보낸다(제목 앞에 [테스트]).
//   도메인 인증 전에 실제 흐름을 본인 메일함에서 확인하려는 용도다.
//
// 메일 주소는 로그에 남기지 않는다.

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const DEFAULT_FROM = "서울체육예약 <onboarding@resend.dev>";
const SEND_TIMEOUT_MS = 10_000;

export type EmailMessage = {
  to: string;
  subject: string;
  html: string;
  text: string;
  // 같은 키로 24시간 안에 다시 보내면 Resend가 한 번만 보낸다(재시도·중복 호출 방지).
  idempotencyKey: string;
};

export type EmailSendResult =
  | { status: "sent"; id: string | null }
  | { status: "disabled" }
  | { status: "failed"; httpStatus: number | null; message: string };

export function isEmailEnabled(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

export async function sendEmail(message: EmailMessage): Promise<EmailSendResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return { status: "disabled" };

  const redirectTo = process.env.EMAIL_REDIRECT_TO?.trim();
  const to = redirectTo || message.to;
  const subject = redirectTo ? `[테스트] ${message.subject}` : message.subject;

  let response: Response;
  try {
    response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": "gym-reservation-web",
        "Idempotency-Key": message.idempotencyKey,
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM?.trim() || DEFAULT_FROM,
        to: [to],
        subject,
        html: message.html,
        text: message.text,
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      status: "failed",
      httpStatus: null,
      message: error instanceof Error ? error.name : "network error",
    };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // 본문이 JSON이 아니어도 상태 코드로 판단한다.
  }

  if (!response.ok) {
    const detail =
      body && typeof body === "object" && "message" in body
        ? // Resend 403 문구에는 계정 주소가 들어간다. 로그로 나갈 수 있어 메일 주소는 가린다.
          String((body as { message: unknown }).message)
            .replace(/[^\s@()<>]+@[^\s@()<>]+/g, "<email>")
            .slice(0, 200)
        : `status=${response.status}`;
    return { status: "failed", httpStatus: response.status, message: detail };
  }

  const id =
    body && typeof body === "object" && typeof (body as { id?: unknown }).id === "string"
      ? (body as { id: string }).id
      : null;
  return { status: "sent", id };
}
