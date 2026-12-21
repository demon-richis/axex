const setup = require("./setup");
const eventmode = require("./eventmode");
const quarantine = require("./quarantine");
const axex = require("./axex");
const ping = require("./ping");
const botVerification = require("./botVerification");
const verificationLog = require("./verificationLog");
const help = require("./help");

module.exports = {
  setup,
  eventmode,
  quarantine,
  axex,
  ping,
  botVerification,
  "bot-verification": botVerification,
  verificationLog,
  "verification-log": verificationLog,
  help,
};
