import { notFound } from "next/navigation";
import { cachedGymRepository } from "@/lib/server/cached-gym-repository";
import { getGymThumbnail } from "@/lib/gym-utils";
import { GymDetailView } from "@/components/gym/gym-detail-view";

type GymDetailPageProps = {
  params: Promise<{
    id: string;
  }>;
};

export async function generateStaticParams() {
  const gyms = await cachedGymRepository.list();

  return gyms.map((gym) => ({ id: gym.id }));
}

export default async function GymDetailPage({ params }: GymDetailPageProps) {
  const { id } = await params;
  const gym = await cachedGymRepository.findById(id);

  if (!gym) {
    notFound();
  }

  return <GymDetailView gym={gym} thumbnail={getGymThumbnail(gym.id)} />;
}
