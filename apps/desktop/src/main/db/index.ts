export {
  bootstrapCatalogDatabase,
  IncompatibleDatabaseSchemaError
} from "./sqliteBootstrap";
export type {
  CatalogDatabaseBootstrapOptions,
  CatalogDatabaseHandle,
  DatabaseHealthReport
} from "./sqliteBootstrap";

export { bootstrapMemoryDatabase } from "./memoryDatabase";
export type {
  MemoryDatabaseBootstrapOptions,
  MemoryDatabaseHandle
} from "./memoryDatabase";
