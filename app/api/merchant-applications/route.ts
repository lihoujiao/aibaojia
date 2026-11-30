import { handleListMerchantApplications, handleSubmitMerchantApplication } from "@/lib/http/handlers";

export function GET(request: Request) {
  return handleListMerchantApplications(request);
}

export function POST(request: Request) {
  return handleSubmitMerchantApplication(request);
}
