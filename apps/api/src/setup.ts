import { config } from "./config.ts";
import { closeTransport, verifySubmission } from "./mailer.ts";
import * as stalwart from "./stalwart.ts";

const dryRun = process.argv.includes("--dry-run");

function step(message: string) {
  console.log(`• ${message}`);
}

async function main() {
  if (!config.stalwartAdmin || !config.stalwartAdminPassword) throw new Error("Set STALWART_ADMIN and STALWART_ADMIN_PASSWORD.");
  if (!config.serviceAccount || !config.servicePassword) throw new Error("Set SERVICE_ACCOUNT and SERVICE_PASSWORD.");
  if (!config.stalwartWebhookUrl || !config.stalwartWebhookToken) throw new Error("Set STALWART_WEBHOOK_URL and STALWART_WEBHOOK_TOKEN.");

  const [local, domainName] = config.serviceAccount.split("@");
  if (!local || !domainName) throw new Error("SERVICE_ACCOUNT must be a full address, e.g. nyxsend@example.com.");

  const domain = await stalwart.findDomain(domainName);
  if (!domain) throw new Error(`Domain ${domainName} does not exist in Stalwart. Use a domain the server already handles.`);

  const account = await stalwart.findAccount(config.serviceAccount);
  if (account) {
    step(`Service account ${config.serviceAccount} exists (${account.id}), updating its password`);
    if (!dryRun) await stalwart.setAccountPassword(account.id, config.servicePassword);
  } else {
    step(`Creating service account ${config.serviceAccount}`);
    if (!dryRun) {
      await stalwart.createAccount({ name: local, domainId: domain.id, password: config.servicePassword, description: "Nyx Send service account" });
    }
  }

  step("Allowing the service account to send from any address on the server's domains");
  if (!dryRun) {
    const changed = await stalwart.ensureSenderException(config.serviceAccount);
    console.log(changed ? "  added the rule" : "  the rule was already there");
  }

  step(`Pointing Stalwart's delivery webhook at ${config.stalwartWebhookUrl}`);
  if (!dryRun) console.log(`  ${await stalwart.ensureWebhook(config.stalwartWebhookUrl, config.stalwartWebhookToken)}`);

  step("Reloading Stalwart settings");
  if (!dryRun) await stalwart.reloadSettings();

  step(`Checking SMTP submission on ${config.submitHost}:${config.submitPort}`);
  if (!dryRun) {
    await verifySubmission();
    closeTransport();
  }
  console.log(dryRun ? "Dry run finished, nothing was changed." : "Done.");
}

main().catch((error: Error) => {
  console.error(`Setup failed: ${error.message}`);
  process.exit(1);
});
