import { handleListProductImages, handleUploadProductImage } from "@/lib/http/handlers";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handleListProductImages(request, id);
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handleUploadProductImage(request, id);
}
