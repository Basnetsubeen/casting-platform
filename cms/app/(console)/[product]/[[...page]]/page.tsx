import ProductPage from "../../../components/console/ProductPage";
import { PRODUCTS } from "../../../lib/products";

export const dynamicParams = false;
export const generateStaticParams = () => PRODUCTS.flatMap((p) => p.groups.flatMap((g) => g.pages.filter((v) => !v.to).map((v) => ({ product: p.id, page: v.id ? [v.id] : [] }))));

export default async function Page({ params }: { params: Promise<{ product: string; page?: string[] }> }) {
  const { product, page } = await params;
  return <ProductPage product={product} id={page?.[0] ?? ""} />;
}
