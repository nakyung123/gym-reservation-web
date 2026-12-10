import { afterEach, describe, expect, it, vi } from "vitest";
import type { Gym } from "@/types/domain";

// next/cache는 Next 요청 밖(vitest)에서 쓸 수 없으므로 대역으로 바꾼다.
// unstable_cache는 호출을 그대로 통과시키고, 받은 key·옵션만 기록한다.
const cacheCalls: { keyParts: string[]; options: unknown }[] = [];
vi.mock("next/cache", () => ({
  unstable_cache: vi.fn(
    (fn: (...args: unknown[]) => unknown, keyParts: string[], options: unknown) => {
      cacheCalls.push({ keyParts, options });
      return fn;
    },
  ),
  revalidateTag: vi.fn(),
}));

const list = vi.fn<() => Promise<Gym[]>>();
const findById = vi.fn<(gymId: string) => Promise<Gym | null>>();
vi.mock("@/lib/gym-repository-provider", () => ({
  gymRepository: { list, findById },
}));

const { revalidateTag } = await import("next/cache");
const {
  cachedGymRepository,
  invalidateGymCache,
  GYM_CACHE_TAG,
  GYM_CACHE_REVALIDATE_SECONDS,
} = await import("@/lib/server/cached-gym-repository");

const gym = { id: "gym-1", name: "테스트 체육관" } as Gym;

afterEach(() => {
  vi.clearAllMocks();
});

describe("cachedGymRepository", () => {
  it("저장소 선택 SSOT(gym-repository-provider)를 거쳐 읽는다", async () => {
    list.mockResolvedValueOnce([gym]);
    findById.mockResolvedValueOnce(gym);

    await expect(cachedGymRepository.list()).resolves.toEqual([gym]);
    await expect(cachedGymRepository.findById("gym-1")).resolves.toEqual(gym);
    expect(findById).toHaveBeenCalledWith("gym-1");
  });

  it("없는 체육관은 null을 그대로 돌려준다(조용히 다른 값으로 바꾸지 않는다)", async () => {
    findById.mockResolvedValueOnce(null);
    await expect(cachedGymRepository.findById("missing")).resolves.toBeNull();
  });

  it("저장소 오류는 그대로 던진다", async () => {
    list.mockRejectedValueOnce(new Error("db down"));
    await expect(cachedGymRepository.list()).rejects.toThrow("db down");
  });

  it("두 캐시 모두 gyms 태그와 만료 시간을 갖고, key가 서로 다르다", () => {
    expect(cacheCalls).toHaveLength(2);
    for (const call of cacheCalls) {
      expect(call.options).toEqual({
        tags: [GYM_CACHE_TAG],
        revalidate: GYM_CACHE_REVALIDATE_SECONDS,
      });
    }
    expect(cacheCalls[0].keyParts).not.toEqual(cacheCalls[1].keyParts);
  });
});

describe("invalidateGymCache", () => {
  it("gyms 태그를 즉시 만료시킨다", () => {
    invalidateGymCache();
    expect(revalidateTag).toHaveBeenCalledWith(GYM_CACHE_TAG, { expire: 0 });
  });

  it("만료가 실패해도 throw하지 않고 stderr에 남긴다(DB 쓰기는 이미 끝난 뒤라서)", () => {
    vi.mocked(revalidateTag).mockImplementationOnce(() => {
      throw new Error("store missing");
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => invalidateGymCache()).not.toThrow();
    expect(errorSpy).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
  });
});
