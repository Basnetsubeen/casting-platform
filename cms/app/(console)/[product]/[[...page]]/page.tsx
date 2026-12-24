import ProductPage from "../../../components/console/ProductPage";
import { MOVED, PRODUCTS } from "../../../lib/products";

export const dynamicParams = false;
export const generateStaticParams = () => [...PRODUCTS.flatMap((p) => p.groups.flatMap((g) => g.pages.map((v) => p.id + "/" + v.id))), ...Object.keys(MOVED)].map((path) => { const [product, page] = path.split("/"); return { product, page: page ? [page] : [] }; });

export default async function Page({ params }: { params: Promise<{ product: string; page?: string[] }> }) {
  const { product, page } = await params;
  return <ProductPage product={product} id={page?.[0] ?? ""} />;
}
