import { readPublic, readPublicSearch } from "../src/evidence";
import { serveResearchGateway } from "../src/research-gateway";

await serveResearchGateway({ search: readPublicSearch, read: readPublic });
