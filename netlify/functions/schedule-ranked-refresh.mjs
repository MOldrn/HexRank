import dispatchRankedRefresh from "../dispatch-ranked-refresh.mjs";

// The three schedules alternate 22- and 23-minute gaps over each three-hour UTC cycle.
export const config = { schedule: "0,22,45 0-23/3 * * *" };
export default dispatchRankedRefresh;
