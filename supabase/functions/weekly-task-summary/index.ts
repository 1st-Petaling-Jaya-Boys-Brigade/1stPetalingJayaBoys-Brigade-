import { handleWeeklyTaskSummary } from './service.ts';

Deno.serve(request => handleWeeklyTaskSummary(request, name => Deno.env.get(name)));
