import dispatchRankedRefresh from "../dispatch-ranked-refresh.mjs";

export const config = { schedule: "7,30,52 1-23/3 * * *" };
export default dispatchRankedRefresh;
