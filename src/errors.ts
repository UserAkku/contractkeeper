export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export class BlockedError extends Error {
  readonly reason: string;
  constructor(reason: string, message?: string) {
    super(message ?? reason);
    this.name = "BlockedError";
    this.reason = reason;
  }
}

export class ToolFailure extends Error {
  readonly tool: string;
  readonly detail: string;
  constructor(tool: string, detail: string) {
    super(`${tool} failed: ${detail}`);
    this.name = "ToolFailure";
    this.tool = tool;
    this.detail = detail;
  }
}
