import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Products" };

export default function Page() {
  return (
    <>
      <PageHeading title="Products" description="Create products and change their prices." />
      <P>The guide is [Products and prices](/products). A price is a whole number in the token's smallest unit.</P>
      <ApiGroup group="products" />
    </>
  );
}
