import { handleQuoteExport } from "@/lib/http/handlers";

export function GET(request: Request) {
  return handleQuoteExport(request);
}