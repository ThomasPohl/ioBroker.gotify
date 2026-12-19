"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var utils = __toESM(require("@iobroker/adapter-core"));
var import_axios = __toESM(require("axios"));
var import_help = require("./lib/help");
class Gotify extends utils.Adapter {
  constructor(options = {}) {
    super({
      ...options,
      name: "gotify"
    });
    this.on("ready", this.onReady.bind(this));
    this.on("message", this.onMessage.bind(this));
    this.on("unload", this.onUnload.bind(this));
  }
  /**
   * Is called when databases are connected and adapter received configuration.
   */
  async onReady() {
    await this.setState("info.connection", false, true);
    await this.migrateLegacyToken();
    await this.encryptStoredTokensIfNeeded();
    if (this.config.url && this.getDefaultToken()) {
      try {
        await import_axios.default.get(`${this.config.url.replace(/\/+$/, "")}/health`, { timeout: 1e3 });
        await this.setState("info.connection", true, true);
        this.log.info(`Gotify adapter configured with ${this.getTokens().length} token(s)`);
      } catch (error) {
        const errorMessage = this.getSafeErrorMessage(error);
        await this.setState("info.lastError", errorMessage, true);
        this.log.warn(`Could not connect to Gotify server: ${errorMessage}`);
      }
    } else {
      this.log.warn("Gotify adapter not configured");
    }
  }
  /**
   * Moves the single token of older versions into the token table as the default token "default".
   * `updateConfig` stores it encrypted (encryptedNative `tokens.token`); the controller restarts the instance.
   */
  async migrateLegacyToken() {
    const legacyToken = this.config.token;
    if (!legacyToken || this.getTokens().length > 0) {
      return;
    }
    const tokens = [{ alias: "default", token: legacyToken, isDefault: true }];
    try {
      await this.updateConfig({ tokens, token: "" });
      this.config.tokens = tokens;
      this.config.token = "";
      this.log.info('Moved the token of the settings into the token table with the alias "default"');
    } catch (error) {
      this.log.warn(`Could not move the token into the token table: ${error?.message ?? error}`);
    }
  }
  /**
   * Safety net for tokens that were stored as plain text, e.g. with `iobroker object set` of an old js-controller:
   * the controller would decrypt the plain text on the next start and the token would be garbage.
   * Admin stores them encrypted itself.
   */
  async encryptStoredTokensIfNeeded() {
    const instanceId = `system.adapter.${this.name}.${this.instance}`;
    const instanceObject = await this.getForeignObjectAsync(instanceId);
    if (!instanceObject?.native) {
      return;
    }
    const isPlain = (value) => typeof value === "string" && value.length > 0 && !value.startsWith("$/aes");
    let changed = false;
    if (isPlain(instanceObject.native.token)) {
      this.config.token = instanceObject.native.token;
      instanceObject.native.token = this.encrypt(instanceObject.native.token);
      changed = true;
    }
    const storedTokens = instanceObject.native.tokens;
    if (Array.isArray(storedTokens)) {
      storedTokens.forEach((entry, i) => {
        if (entry && isPlain(entry.token)) {
          const runtimeEntry = this.config.tokens?.[i];
          if (runtimeEntry) {
            runtimeEntry.token = entry.token;
          }
          entry.token = this.encrypt(entry.token);
          changed = true;
        }
      });
    }
    if (changed) {
      await this.extendForeignObjectAsync(instanceId, instanceObject);
      this.log.info("Gotify tokens are now stored encrypted");
    }
  }
  /** The configured tokens that have a value */
  getTokens() {
    if (!Array.isArray(this.config.tokens)) {
      return [];
    }
    return this.config.tokens.filter((entry) => entry && typeof entry.token === "string" && entry.token);
  }
  /** The token marked as default, else the first one, else the single token of older versions */
  getDefaultToken() {
    const tokens = this.getTokens();
    return (tokens.find((entry) => entry.isDefault) ?? tokens[0])?.token || this.config.token || void 0;
  }
  /**
   * The token a message is sent with: its own token, else the one of its alias, else the default token
   *
   * @param message the message to send
   */
  resolveToken(message) {
    if (message.token) {
      return { token: message.token };
    }
    if (message.alias) {
      const alias = String(message.alias).trim().toLowerCase();
      const entry = this.getTokens().find((t) => (t.alias || "").trim().toLowerCase() === alias);
      if (!entry) {
        return { error: `Unknown token alias "${message.alias}"` };
      }
      return { token: entry.token };
    }
    const token = this.getDefaultToken();
    return token ? { token } : { error: "Gotify is not configured" };
  }
  /**
   * Is called when adapter shuts down - callback has to be called under any circumstances!
   *
   * @param callback Callback to be called after shutdown
   */
  onUnload(callback) {
    try {
      callback();
    } catch (e) {
      this.log.error(`Error during unload: ${JSON.stringify(e)}`);
      callback();
    }
  }
  async onMessage(obj) {
    if (typeof obj === "object" && obj.command === "help") {
      if (obj.callback) {
        this.sendTo(obj.from, obj.command, { help: import_help.HELP, commands: import_help.COMMANDS }, obj.callback);
      }
      return;
    }
    if (typeof obj === "object" && obj.message) {
      if (obj.command === "send") {
        const sent = await this.sendMessage(obj.message);
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { sent }, obj.callback);
        }
      } else if (obj.command === "sendNotification") {
        await this.processNotification(obj);
      }
    }
  }
  async processNotification(obj) {
    let sent = false;
    try {
      sent = await this.sendMessage(this.formatNotification(obj.message));
    } catch {
      sent = false;
      await this.setState("info.lastError", "Unexpected error", true);
    }
    if (obj.callback) {
      this.sendTo(obj.from, "sendNotification", { sent }, obj.callback);
    }
  }
  formatNotification(notification) {
    const instances = notification.category.instances;
    const readableInstances = Object.entries(instances).map(
      ([instance, entry]) => `${instance.substring("system.adapter.".length)}: ${this.getLatestMessage(entry.messages)}`
    );
    const text = [notification.category.description, `${notification.host}:`, ...readableInstances].join("\n");
    return {
      message: text,
      title: notification.category.name,
      priority: this.getPriority(notification.severity),
      contentType: "text/plain"
    };
  }
  getPriority(severity) {
    switch (severity) {
      case "notify":
        return 1;
      case "info":
        return 4;
      case "alert":
        return 10;
      default:
        return 4;
    }
  }
  async sendMessage(message) {
    const { token, error } = this.resolveToken(message);
    if (!this.config.url || !token) {
      const reason = this.config.url && error || "Gotify is not configured";
      await this.setState("info.lastError", reason, true);
      if (reason === "Gotify is not configured") {
        await this.setState("info.connection", false, true);
        this.log.error("Cannot send notification while Gotify is not configured");
      } else {
        this.log.error(`Cannot send notification: ${reason}`);
      }
      return false;
    }
    try {
      await import_axios.default.post(
        `${this.config.url.replace(/\/+$/, "")}/message`,
        {
          title: message.title,
          message: message.message,
          priority: message.priority,
          extras: {
            "client::display": {
              contentType: message.contentType
            }
          }
        },
        {
          timeout: 1e3,
          headers: { "X-Gotify-Key": token }
        }
      );
      await this.setState("info.connection", true, true);
      await this.setState("info.lastSuccess", Date.now(), true);
      await this.setState("info.lastError", "", true);
      this.log.debug("Successfully sent message to gotify");
      return true;
    } catch (error2) {
      const errorMessage = this.getSafeErrorMessage(error2);
      await this.setState("info.connection", false, true);
      await this.setState("info.lastError", errorMessage, true);
      this.log.error(`Error while sending message to gotify: ${errorMessage}`);
      return false;
    }
  }
  getSafeErrorMessage(error) {
    if (import_axios.default.isAxiosError(error)) {
      if (error.response) {
        return `HTTP ${error.response.status}`;
      }
      return error.code || "Network error";
    }
    return "Unexpected error";
  }
  getLatestMessage(messages) {
    const latestMessage = messages.sort((a, b) => a.ts < b.ts ? 1 : -1)[0];
    return `${new Date(latestMessage.ts).toLocaleString()} ${latestMessage.message}`;
  }
}
if (require.main !== module) {
  module.exports = (options) => new Gotify(options);
} else {
  (() => new Gotify())();
}
//# sourceMappingURL=main.js.map
