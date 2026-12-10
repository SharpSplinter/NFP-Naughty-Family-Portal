export type UserBattleStatKey = "strength" | "defense" | "speed" | "dexterity";
export type UserBattleStats = Record<UserBattleStatKey, number>;
export declare const USER_BATTLE_STAT_KEYS: readonly UserBattleStatKey[];
export declare function parseTornUserBattleStats(payload: unknown): UserBattleStats | null;
