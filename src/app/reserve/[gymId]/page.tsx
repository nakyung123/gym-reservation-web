import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { ReservationForm } from "@/components/reservation/reservation-form";
import { cachedGymRepository } from "@/lib/server/cached-gym-repository";
import { getPublicPaymentConfig } from "@/lib/server/payment/payment-config";

type ReservePageProps = {
  params: Promise<{
    gymId: string;
  }>;
};

export async function generateStaticParams() {
  const gyms = await cachedGymRepository.list();

  return gyms.map((gym) => ({ gymId: gym.id }));
}

export default async function ReservePage({ params }: ReservePageProps) {
  const { gymId } = await params;
  const gym = await cachedGymRepository.findById(gymId);

  if (!gym) {
    notFound();
  }

  const t = await getTranslations("Reserve");

  return (
    <main className="bg-background px-5 py-8 text-foreground sm:px-8 sm:py-12">
      {/* ReservationForm이 useSearchParams로 ?sport=&date=&time= 쿼리를
          폼 초기값에 반영하므로 정적 프리렌더 경로에서 Suspense 경계가 필요하다. */}
      <Suspense
        fallback={
          <div className="mx-auto w-full max-w-190 rounded-2xl border border-line bg-white p-6 text-sm font-semibold text-slate-500 shadow-sm">
            {t("formPreparing")}
          </div>
        }
      >
        <ReservationForm gym={gym} payment={getPublicPaymentConfig()} />
      </Suspense>
    </main>
  );
}
