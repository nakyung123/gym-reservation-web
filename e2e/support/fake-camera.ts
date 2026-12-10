import type { Page } from "@playwright/test";

// 가짜 카메라: getUserMedia 가 캔버스 영상(captureStream)을 돌려주게 바꾼다.
// 캔버스에는 window.__e2eQrSvg 에 넣은 QR(SVG)을 흰 배경 가운데 그린다. 관리자 스캐너는 이 영상을
// 실제 카메라처럼 받아 jsQR 로 읽는다. 페이지 스크립트보다 먼저 실행되어야 하므로 addInitScript 로 넣는다.
function installFakeCamera() {
  const w = window as unknown as { __e2eQrSvg?: string };
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 480;
  const context = canvas.getContext("2d");
  let drawnSource: string | null = null;
  let image: HTMLImageElement | null = null;

  const draw = () => {
    if (!context) return;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const source = w.__e2eQrSvg ?? null;
    if (source && source !== drawnSource) {
      drawnSource = source;
      const next = new Image();
      next.onload = () => {
        image = next;
      };
      next.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
    }
    if (image) context.drawImage(image, 170, 90, 300, 300);
  };
  draw();
  window.setInterval(draw, 100);

  const getUserMedia = async () => canvas.captureStream(15);
  if (navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = getUserMedia;
  } else {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
  }
}

export async function attachFakeCamera(page: Page) {
  await page.addInitScript(installFakeCamera);
}

// 사용자 화면의 QR(SVG)을 가짜 카메라에 비춘다.
export async function showQrToCamera(page: Page, svg: string) {
  // React가 그린 SVG에 xmlns 가 빠지면 이미지로 읽히지 않는다.
  const source = svg.includes("xmlns=")
    ? svg
    : svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  await page.evaluate((value) => {
    (window as unknown as { __e2eQrSvg?: string }).__e2eQrSvg = value;
  }, source);
}
