import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { loadAndValidateDataset, seedCatalog } from '../src/services/datasetService';

async function seed(): Promise<void> {
  const { data, report } = await loadAndValidateDataset();
  await connectDatabase();
  await seedCatalog(data);
  console.log(JSON.stringify({ seeded: true, ...report }, null, 2));
}

seed().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}).finally(async () => {
  await disconnectDatabase();
});
