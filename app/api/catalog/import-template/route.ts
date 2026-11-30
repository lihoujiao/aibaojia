import { handleImportTemplate } from "@/lib/http/handlers";

export function GET(request: Request) {
  return handleImportTemplate(request);
}
