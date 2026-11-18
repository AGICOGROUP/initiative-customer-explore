import {sqliteTable,text,integer} from 'drizzle-orm/sqlite-core';
export const runs=sqliteTable('research_runs',{
 id:text('id').primaryKey(),requestKey:text('request_key').notNull().unique(),input:text('input').notNull(),
 status:text('status').notNull().default('queued'),stage:text('stage').notNull().default('等待云端领取'),summary:text('summary').notNull().default(''),
 checkpoint:text('checkpoint').notNull().default('{}'),leaseToken:text('lease_token'),leaseUntil:integer('lease_until'),parentId:text('parent_id'),
 createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull(),cancelRequested:integer('cancel_requested').notNull().default(0)
});
export const companies=sqliteTable('research_companies',{id:text('id').primaryKey(),identityKey:text('identity_key').notNull().unique(),name:text('name').notNull(),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull()});
export const versions=sqliteTable('research_versions',{id:text('id').primaryKey(),companyId:text('company_id').notNull().references(()=>companies.id),runId:text('run_id').notNull().references(()=>runs.id),dossier:text('dossier').notNull(),profile:text('profile').notNull(),relation:text('relation').notNull(),createdAt:text('created_at').notNull()});
export const events=sqliteTable('research_events',{id:text('id').primaryKey(),runId:text('run_id').notNull().references(()=>runs.id),kind:text('kind').notNull(),message:text('message').notNull(),payload:text('payload').notNull().default('{}'),createdAt:text('created_at').notNull()});
export const sources=sqliteTable('research_sources',{id:text('id').primaryKey(),runId:text('run_id').notNull().references(()=>runs.id),url:text('url').notNull(),title:text('title').notNull(),content:text('content').notNull(),status:text('status').notNull(),fetchedAt:text('fetched_at').notNull()});
export const directions=sqliteTable('research_directions',{id:text('id').primaryKey(),runId:text('run_id').notNull().references(()=>runs.id),scope:text('scope').notNull(),progress:text('progress').notNull(),createdAt:text('created_at').notNull()});
