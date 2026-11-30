import { handleGetProductDetail, handlePutProductDetail } from "@/lib/http/handlers";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handleGetProductDetail(request, id);
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handlePutProductDetail(request, id);
}
