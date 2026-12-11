/** Minimum ioredis-compatible surface required by the Redis providers. */
export interface RedisClientLike {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    ...args: Array<string | number>
  ): Promise<string | null>;
  del(...keys: string[]): Promise<number>;
  scan(
    cursor: string,
    ...args: Array<string | number>
  ): Promise<[string, string[]]>;
  scanIterator?(options: {
    MATCH: string;
    COUNT: number;
  }): AsyncIterable<string>;
  eval(
    script: string,
    numberOfKeys: number,
    ...args: Array<string | number>
  ): Promise<number | string | null>;
}
