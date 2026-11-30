import { handleJudgeDueTimeouts } from "@/lib/cron-timeout";

export function GET(request: Request) {
  return handleJudgeDueTimeouts(request);
}

export function POST(request: Request) {
  return handleJudgeDueTimeouts(request);
}
