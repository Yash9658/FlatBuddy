export function buildConnectionPairKey(userIdA: string, userIdB: string) {
  return userIdA < userIdB ? `${userIdA}:${userIdB}` : `${userIdB}:${userIdA}`;
}
