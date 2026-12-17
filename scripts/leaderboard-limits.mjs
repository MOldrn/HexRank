export const leaderboardLimits = { classic4p: 3000, classic1v1: 2000 };

export function supportedBoardSizes(boards) {
  const fourPlayer = boards?.classic4p?.players?.length;
  const duel = boards?.classic1v1?.players?.length;
  return (fourPlayer === leaderboardLimits.classic4p && duel === leaderboardLimits.classic1v1) ||
    (fourPlayer === duel && (duel === 1250 || duel === 2000));
}
