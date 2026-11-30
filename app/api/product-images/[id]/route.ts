import { handleDeleteProductImage, handleReadProductImage } from "@/lib/http/handlers";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handleReadProductImage(request, id);
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handleDeleteProductImage(request, id);
}
