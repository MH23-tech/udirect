import { AmoCRMClient } from "../src/amocrm/client.js";

async function main() {
  const amo = new AmoCRMClient();
  console.log(`Подключаюсь к https://${amo.subdomain || "???"}.${amo.domain}/api/v4 ...`);

  const account = await amo.getAccount();
  console.log(`\n✅ Успешное подключение к amoCRM!`);
  console.log(`   Аккаунт: ${account.name} (ID: ${account.id})`);
  console.log(`   Поддомен: ${account.subdomain}.${amo.domain}`);

  const pipelinesRes = await amo.listPipelines();
  const pipelines = pipelinesRes?._embedded?.pipelines || [];
  console.log(`\n📊 Воронки (${pipelines.length}):`);
  for (const p of pipelines) {
    console.log(`   • ${p.name} (pipeline_id: ${p.id})`);
    const statuses = p._embedded?.statuses || [];
    for (const s of statuses) {
      console.log(`       - ${s.name} (status_id: ${s.id})`);
    }
  }
}

main().catch((err) => {
  console.error("\n❌ Ошибка подключения к amoCRM:");
  console.error("  ", err.message);
  process.exit(1);
});
