"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var help_exports = {};
__export(help_exports, {
  COMMANDS: () => COMMANDS,
  HELP: () => HELP
});
module.exports = __toCommonJS(help_exports);
const COMMANDS = [
  { command: "help", write: false },
  { command: "send", write: true },
  { command: "sendNotification", write: true }
];
const HELP = `ioBroker.gotify: sends push notifications to a Gotify server; every client (app, browser) of the
Gotify user who owns the application gets them. An agent can send a message with title and priority; it cannot
receive messages.

Commands (sendTo gotify.0):
- send {message, title?, priority?, contentType?, alias?, token?}: sends a push notification. message: the text
  (required). title: default the name of the application in Gotify. priority: 0 to 10, default the default priority
  of the application; in the Android app 0 = no notification, 1-3 = silent, 4-7 = with sound, 8-10 = also vibration.
  contentType: "text/plain" (default) or "text/markdown". alias: the alias of one of the applications of the
  settings (not case sensitive); without it the default application is used, an unknown alias sends nothing.
  token: the token of another Gotify application, wins over alias. Answer {sent: true | false}; on false
  info.lastError holds the reason.
- sendNotification: for the notification-manager, not for agents.

States (gotify.0.*): info.lastError (reason of the last failure, e.g. "HTTP 401" = wrong token, "ECONNREFUSED"),
info.lastSuccess (time of the last sent message), info.connection.

How to talk to the user:
- Without alias and token the message goes to the default Gotify application of the settings, usually the user's
  own. Use an alias only if the user names that application; ask if it is not clear which one is meant. A token of
  another application (possibly of other people) only on the user's explicit request.
- Use priority 8 or more only for urgent messages.
- Tell the user whether the message was sent; on {sent: false} read info.lastError and say why.`;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  COMMANDS,
  HELP
});
//# sourceMappingURL=help.js.map
