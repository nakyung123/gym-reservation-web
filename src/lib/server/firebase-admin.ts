import "server-only";
import {
  cert,
  applicationDefault,
  getApps,
  initializeApp,
  type App,
} from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";

let cachedApp: App | null = null;
let cachedAuth: Auth | null = null;

function initAdminApp(): App {
  const existing = getApps();
  if (existing.length > 0) {
    return existing[0];
  }

  // E2E 전용: FIREBASE_AUTH_EMULATOR_HOST가 있으면 Admin SDK가 알아서 Auth 에뮬레이터로 붙는다.
  // 에뮬레이터는 서비스 계정 키가 필요 없어 프로젝트 ID만 넘긴다(클라이언트와 같은 demo- 프로젝트).
  // 운영 빌드에 이 값이 들어가면 scripts/check-admin-env.mjs 가 빌드를 막는다.
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST?.trim()) {
    const emulatorProjectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim();
    if (!emulatorProjectId) {
      throw new Error(
        "FIREBASE_AUTH_EMULATOR_HOST 사용 시 NEXT_PUBLIC_FIREBASE_PROJECT_ID가 필요합니다.",
      );
    }
    return initializeApp({ projectId: emulatorProjectId });
  }

  const projectId = process.env.FIREBASE_ADMIN_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_ADMIN_PRIVATE_KEY;

  // 옵션 ㄴ: env에 3개 값 직접 주입한 경우.
  if (projectId && clientEmail && privateKey) {
    return initializeApp({
      credential: cert({
        projectId,
        clientEmail,
        // .env에 \n으로 들어온 개행을 실제 개행으로 복원.
        privateKey: privateKey.replace(/\\n/g, "\n"),
      }),
    });
  }

  // 옵션 ㄱ: GOOGLE_APPLICATION_CREDENTIALS 경로 또는 ADC.
  return initializeApp({ credential: applicationDefault() });
}

function getAdminApp(): App {
  if (cachedApp) {
    return cachedApp;
  }
  cachedApp = initAdminApp();
  return cachedApp;
}

export function getAdminAuth(): Auth {
  if (cachedAuth) {
    return cachedAuth;
  }
  cachedAuth = getAuth(getAdminApp());
  return cachedAuth;
}
