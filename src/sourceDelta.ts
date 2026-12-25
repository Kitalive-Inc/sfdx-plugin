import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { Connection, SfError } from '@salesforce/core';
import {
  ForceIgnore,
  MetadataResolver,
  SourceComponent,
} from '@salesforce/source-deploy-retrieve';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import fs from 'fs-extra';
import sgd from 'sfdx-git-delta';
import { stubApexMethods } from './apex.js';
import { emptyFlowXml } from './flow.js';
import { chunk as chunkArray } from './utils.js';

const execFileAsync = promisify(execFile);
const namespace = 'http://soap.sforce.com/2006/04/metadata';
const forcedRecreateTypes = new Set([
  'Formula',
  'Summary',
  'MasterDetail',
  'Lookup',
  'EncryptedText',
]);
const relationshipTypes = new Set(['MasterDetail', 'Lookup']);
const autoCleanupTypes = new Set([
  'Layout',
  'Report',
  'ListView',
  'Profile',
  'PermissionSet',
]);

export type FieldTypeChange = {
  fullName: string;
  fromType: string;
  toType: string;
  path: string;
  warning: string;
  requiresRecreation: boolean;
};

export type ManualReview = {
  path: string;
  line?: number;
  reason: string;
};

export type SourceDeltaResult = {
  outputDirectory: string;
  deploymentInstructions: string;
  diagnostics: string[];
  fieldTypeChanges: FieldTypeChange[];
  fieldDependencies: FieldDependency[];
  optionalReferenceEditSteps: string[];
  flows: string[];
  manualReview: ManualReview[];
  warnings: string[];
  hardBlockers: string[];
  deploySteps: string[];
  manifests: {
    package: string;
    preDestructive?: string;
    postDestructive?: string;
    preDeployPackage?: string;
    preDeployPostDestructive?: string;
  };
};

export type SourceReferenceEditResult = {
  outputDirectory: string;
  deploymentInstructions: string;
  paths: Array<{ path: string; changed: boolean }>;
  manualReview: ManualReview[];
  warnings: string[];
  deploySteps: string[];
  manifests: SourceDeltaResult['manifests'];
};

type Manifest = Map<string, Set<string>>;

function hasManifestMembers(manifest: Manifest): boolean {
  return [...manifest.values()].some((members) => members.size > 0);
}

type Dependency = {
  id: string;
  type: string;
  fullName: string;
  managed: boolean;
  fieldNames: string[];
  restore?: boolean;
};

type FieldDependency = Pick<
  Dependency,
  'type' | 'fullName' | 'managed' | 'fieldNames'
> & {
  path?: string;
};

type ResolvedMetadata = { id: string; fullName: string; managed: boolean };

type DependencyIssue = { fieldName: string; message: string };

type DependencyRow = {
  MetadataComponentId: string;
  MetadataComponentType: string;
  RefMetadataComponentId: string;
};

type ToolingCustomFieldRow = {
  Id: string;
  DeveloperName: string;
  NamespacePrefix?: string;
  TableEnumOrId: string;
};

type EntityDefinitionRow = {
  DurableId: string;
  QualifiedApiName: string;
};

type ToolingFieldDefinitionRow = {
  DurableId: string;
  EntityDefinitionId: string;
  NamespacePrefix?: string;
  QualifiedApiName: string;
};

type ToolingFlowRow = { Id: string; DefinitionId: string };

type ToolingFlowDefinitionRow = {
  Id: string;
  DeveloperName: string;
  NamespacePrefix?: string | null;
};

type CustomFieldName = {
  fullName: string;
  objectName: string;
  fieldName: string;
};

type PackageDirectory = { [key: string]: unknown; path: string };

type DeploymentStep = {
  command: string;
  title: string;
};

type FlowMetadataFile = {
  Flow?: {
    apiVersion?: string;
    label?: string;
    processType?: string;
  };
};

type FieldSetItem = {
  [key: symbol]: { startIndex?: number; endIndex?: number } | undefined;
  field?: string;
};

type FieldSetXml = {
  FieldSet?: {
    availableFields?: FieldSetItem | FieldSetItem[];
    displayedFields?: FieldSetItem | FieldSetItem[];
  };
};

export type GenerateSourceDeltaOptions = {
  root: string;
  packageDirectories: PackageDirectory[];
  from: string;
  outputDirectory: string;
  apiVersion?: string;
  force?: boolean;
  verbose?: boolean;
  targetOrg?: string;
  connection?: Connection;
};

export type EditSourceReferencesOptions = {
  root: string;
  packageDirectories: PackageDirectory[];
  from: string;
  fields: string[];
  paths: string[];
  outputDirectory: string;
  targetOrg?: string;
  force?: boolean;
  apiVersion?: string;
};

const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  trimValues: false,
});
const builder = new XMLBuilder({
  ignoreAttributes: false,
  format: true,
  indentBy: '    ',
  suppressEmptyNode: true,
});

async function git(root: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  return result.stdout.trimEnd();
}

async function gitFile(
  root: string,
  revision: string,
  filepath: string
): Promise<string | undefined> {
  try {
    return await git(root, ['show', `${revision}:${filepath}`]);
  } catch {
    return undefined;
  }
}

function array<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function fieldType(
  xml: string
): { type: string; formula: boolean } | undefined {
  const { CustomField: field } = parser.parse(xml) as {
    CustomField?: { type?: string; formula?: unknown };
  };
  const type = typeof field?.type === 'string' ? field.type.trim() : '';
  return type ? { type, formula: field?.formula !== undefined } : undefined;
}

function fieldFullName(filepath: string): string | undefined {
  const normalized = filepath.replaceAll('\\', '/');
  const match = normalized.match(
    /(?:^|\/)objects\/([^/]+)\/fields\/([^/]+)\.field-meta\.xml$/
  );
  return match ? `${match[1]}.${match[2]}` : undefined;
}

async function detectFieldTypeChanges(
  options: GenerateSourceDeltaOptions,
  forceIgnore: ForceIgnore
): Promise<FieldTypeChange[]> {
  const changed = await git(options.root, [
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    options.from,
    'HEAD',
    '--',
    ...options.packageDirectories.map((item) => item.path),
  ]);
  const removed = new Map<string, string[]>();
  const added = new Map<string, Array<{ filepath: string; xml: string }>>();
  const results: FieldTypeChange[] = [];
  const compare = (
    fullName: string,
    filepath: string,
    fromXml: string,
    toXml: string
  ): void => {
    const from = fieldType(fromXml);
    const to = fieldType(toXml);
    if (!from || !to || (from.type === to.type && from.formula === to.formula))
      return;
    const formulaReturnChange = from.formula && to.formula;
    const fromType = from.formula
      ? formulaReturnChange
        ? `Formula (${from.type})`
        : 'Formula'
      : from.type;
    const toType = to.formula
      ? formulaReturnChange
        ? `Formula (${to.type})`
        : 'Formula'
      : to.type;
    const requiresRecreation =
      !formulaReturnChange &&
      !(relationshipTypes.has(fromType) && relationshipTypes.has(toType)) &&
      (forcedRecreateTypes.has(fromType) || forcedRecreateTypes.has(toType));
    const change = `${fromType} -> ${toType}`;
    results.push({
      fullName,
      fromType,
      toType,
      path: filepath,
      requiresRecreation,
      warning: requiresRecreation
        ? `${fullName}: deleting and recreating the field can discard stored data (${change})`
        : `${fullName}: field type changed (${change})`,
    });
  };
  for (const filepath of changed.split('\0').filter(Boolean)) {
    const fullName = fieldFullName(filepath);
    if (!fullName || forceIgnore.denies(path.join(options.root, filepath)))
      continue;
    // eslint-disable-next-line no-await-in-loop
    const [fromXml, toXml] = await Promise.all([
      gitFile(options.root, options.from, filepath),
      gitFile(options.root, 'HEAD', filepath),
    ]);
    if (fromXml && toXml) compare(fullName, filepath, fromXml, toXml);
    else if (fromXml)
      removed.set(fullName, [...(removed.get(fullName) ?? []), fromXml]);
    else if (toXml)
      added.set(fullName, [
        ...(added.get(fullName) ?? []),
        { filepath, xml: toXml },
      ]);
  }
  for (const [fullName, [destination, ...duplicates]] of added) {
    const from = removed.get(fullName);
    if (from?.length === 1 && !duplicates.length)
      compare(fullName, destination.filepath, from[0], destination.xml);
  }
  return results.sort((a, b) => a.fullName.localeCompare(b.fullName));
}

function parseManifest(xml: string | undefined): {
  manifest: Manifest;
  version?: string;
} {
  const manifest: Manifest = new Map();
  if (!xml) return { manifest };
  const data = parser.parse(xml) as {
    Package?: {
      types?: Array<{ name: string; members?: string | string[] }>;
      version?: string;
    };
  };
  for (const type of array(data.Package?.types)) {
    manifest.set(type.name, new Set(array(type.members)));
  }
  return { manifest, version: data.Package?.version };
}

function decodeLayoutName(fullName: string): string {
  try {
    return decodeURIComponent(fullName);
  } catch {
    // A literal percent sign can appear in a Layout name.
    return fullName;
  }
}

function metadataKey(type: string, fullName: string): string {
  return `${type}#${type === 'Layout' ? decodeLayoutName(fullName) : fullName}`;
}

function layoutManifestMember(fullName: string): string {
  const decoded = decodeLayoutName(fullName);
  // Keep escaped literal percent sequences stable when a manifest is rewritten.
  if (decoded.includes('%') && decodeLayoutName(decoded) !== decoded)
    return fullName;
  return decoded;
}

function hasManifestMember(
  manifest: Manifest,
  type: string,
  fullName: string
): boolean {
  const members = manifest.get(type);
  if (members?.has(fullName)) return true;
  if (!members || type !== 'Layout') return false;
  const key = metadataKey(type, fullName);
  return [...members].some((member) => metadataKey(type, member) === key);
}

function addManifest(manifest: Manifest, type: string, fullName: string): void {
  if (hasManifestMember(manifest, type, fullName)) return;
  const members = manifest.get(type) ?? new Set<string>();
  members.add(fullName);
  manifest.set(type, members);
}

function removeManifest(
  manifest: Manifest,
  type: string,
  fullName: string
): void {
  const members = manifest.get(type);
  members?.delete(fullName);
  if (members?.size === 0) manifest.delete(type);
}

function manifestXml(manifest: Manifest, version: string): string {
  const types = [...manifest]
    .filter(([, members]) => members.size)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, members]) => {
      const manifestMembers =
        name === 'Layout'
          ? new Set(Array.from(members, layoutManifestMember))
          : members;
      return {
        members: [...manifestMembers].sort((a, b) => a.localeCompare(b)),
        name,
      };
    });
  const content = builder.build({
    Package: {
      '@_xmlns': namespace,
      types,
      version,
    },
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${content}\n`;
}

async function sourceIndex(
  root: string,
  packageDirectories: PackageDirectory[]
): Promise<Map<string, SourceComponent>> {
  const resolver = new MetadataResolver(undefined, undefined, true);
  const index = new Map<string, SourceComponent>();
  const add = (component: SourceComponent): void => {
    index.set(metadataKey(component.type.name, component.fullName), component);
    component.getChildren().forEach(add);
  };
  for (const directory of packageDirectories) {
    const absolute = path.join(root, directory.path);
    // eslint-disable-next-line no-await-in-loop
    if (!(await fs.pathExists(absolute))) continue;
    for (const component of resolver.getComponentsFromPath(absolute)) {
      add(component);
    }
  }
  return index;
}

async function sourcePathsAtRevision(
  root: string,
  revision: string,
  packageDirectories: PackageDirectory[],
  forceIgnore: ForceIgnore
): Promise<Map<string, string>> {
  const paths = await git(root, [
    'ls-tree',
    '-r',
    '--name-only',
    '-z',
    revision,
    '--',
    ...packageDirectories.map((directory) => directory.path),
  ]);
  const result = new Map<string, string>();
  for (const filepath of paths.split('\0').filter(Boolean)) {
    if (forceIgnore.denies(path.join(root, filepath))) continue;
    const info = metadataInfo(filepath);
    if (info) result.set(metadataKey(info.type, info.fullName), filepath);
  }
  return result;
}

class DependencyResolver {
  private readonly metadataByType = new Map<
    string,
    Map<string, ResolvedMetadata>
  >();

  public constructor(
    private readonly conn: Connection,
    private readonly diagnostics?: string[]
  ) {}

  public async resolve(fields: FieldTypeChange[]): Promise<{
    dependencies: Dependency[];
    unresolved: DependencyIssue[];
  }> {
    const unresolved: DependencyIssue[] = [];
    const customFields = await this.targetCustomFields(fields, unresolved);
    const seen = new Map<string, Dependency>();
    const rows: DependencyRow[] = [];
    const fieldNameById = new Map<string, string>();
    for (const field of fields) {
      const fieldName = field.fullName;
      const item = customFields.get(fieldName);
      if (!item) {
        if (!unresolved.some((issue) => issue.fieldName === fieldName))
          unresolved.push({
            fieldName,
            message: `CustomField was not found in the org: ${fieldName}`,
          });
        continue;
      }
      const id = this.dependencyQueryId(item.id);
      fieldNameById.set(this.salesforceIdKey(id), fieldName);
      try {
        // eslint-disable-next-line no-await-in-loop
        const result = (await this.conn.tooling
          .sobject('MetadataComponentDependency')
          .select(
            'MetadataComponentId, MetadataComponentType, RefMetadataComponentId'
          )
          .where({ RefMetadataComponentId: id })) as unknown as DependencyRow[];
        if (result.length >= 2000)
          unresolved.push({
            fieldName,
            message: `Tooling API dependency results may be incomplete for ${fieldName} (2,000 record limit)`,
          });
        rows.push(
          ...result.filter(
            (row) =>
              this.salesforceIdKey(row.RefMetadataComponentId) ===
                this.salesforceIdKey(id) &&
              (field.requiresRecreation ||
                !autoCleanupTypes.has(row.MetadataComponentType))
          )
        );
      } catch (error) {
        unresolved.push({
          fieldName,
          message: `Unable to query dependencies for ${fieldName}: ${String(
            error
          )}`,
        });
      }
    }
    const rowsByType = new Map<string, DependencyRow[]>();
    for (const row of rows) {
      const items = rowsByType.get(row.MetadataComponentType) ?? [];
      items.push(row);
      rowsByType.set(row.MetadataComponentType, items);
    }
    for (const [type, typeRows] of rowsByType) {
      // eslint-disable-next-line no-await-in-loop
      const metadata = await this.dependencyMetadata(type, typeRows);
      for (const row of typeRows) {
        const fieldName = fieldNameById.get(
          this.salesforceIdKey(row.RefMetadataComponentId)
        );
        if (!fieldName) continue;
        const item =
          metadata.get(row.MetadataComponentId) ??
          metadata.get(row.MetadataComponentId.slice(0, 15));
        if (!item) {
          if (autoCleanupTypes.has(type)) continue;
          unresolved.push({
            fieldName,
            message: `Unable to resolve ${type} with id ${row.MetadataComponentId} (references ${fieldName})`,
          });
          continue;
        }
        const existing = seen.get(item.id);
        if (existing) {
          if (!existing.fieldNames.includes(fieldName))
            existing.fieldNames.push(fieldName);
          continue;
        }
        seen.set(item.id, {
          id: item.id,
          type,
          fullName: item.fullName,
          managed: item.managed,
          fieldNames: [fieldName],
        });
      }
    }
    return { dependencies: [...seen.values()], unresolved };
  }

  private async dependencyMetadata(
    type: string,
    rows: DependencyRow[]
  ): Promise<Map<string, ResolvedMetadata>> {
    if (type === 'CustomField') {
      return this.customFieldsByIds(
        rows.map((row) => row.MetadataComponentId)
      ).catch(() => new Map<string, ResolvedMetadata>());
    }
    if (type === 'Flow') {
      return this.flowsByIds(rows.map((row) => row.MetadataComponentId));
    }
    return this.metadata(type);
  }

  private async flowsByIds(
    ids: string[]
  ): Promise<Map<string, ResolvedMetadata>> {
    const versionIds = ids.filter((id) =>
      /^301[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/.test(id)
    );
    const versions = await this.flowRowsByIds<ToolingFlowRow>(
      'Flow',
      'Id, DefinitionId',
      versionIds
    );
    const definitions = await this.flowRowsByIds<ToolingFlowDefinitionRow>(
      'FlowDefinition',
      'Id, DeveloperName, NamespacePrefix',
      versions.map((version) => version.DefinitionId)
    );
    const byDefinitionId = new Map<string, ResolvedMetadata>();
    const byName = new Map<string, ResolvedMetadata>();
    for (const { Id, DeveloperName, NamespacePrefix } of definitions) {
      const fullName = NamespacePrefix
        ? `${NamespacePrefix}__${DeveloperName}`
        : DeveloperName;
      const item = { id: Id, fullName, managed: Boolean(NamespacePrefix) };
      byDefinitionId.set(Id.slice(0, 15), item);
      byName.set(fullName, item);
    }
    const result = new Map<string, ResolvedMetadata>();
    for (const version of versions) {
      const item = byDefinitionId.get(version.DefinitionId.slice(0, 15));
      if (item) result.set(version.Id.slice(0, 15), item);
    }
    const missingIds = [...new Set(ids)].filter(
      (id) => !result.has(id.slice(0, 15))
    );
    if (missingIds.length) {
      const listed = await this.metadata('Flow');
      for (const id of missingIds) {
        const idKey = id.slice(0, 15);
        const item = listed.get(id) ?? listed.get(idKey);
        if (!item) continue;
        const resolved = byName.get(item.fullName) ?? item;
        byName.set(item.fullName, resolved);
        result.set(idKey, resolved);
      }
    }
    return result;
  }

  private async flowRowsByIds<Row>(
    type: 'Flow' | 'FlowDefinition',
    fields: string,
    ids: string[]
  ): Promise<Row[]> {
    const rows: Row[] = [];
    const uniqueIds = [...new Set(ids.map((id) => this.dependencyQueryId(id)))];
    for (const batch of chunkArray(uniqueIds, 200)) {
      const where = { Id: batch };
      this.diagnostic(`${type} query`, { where });
      try {
        // eslint-disable-next-line no-await-in-loop
        const result = (await this.conn.tooling
          .sobject(type)
          .select(fields)
          .where(where)) as unknown as Row[];
        this.diagnostic(`${type} result`, result);
        rows.push(...result);
      } catch (error) {
        this.diagnostic(`${type} query failed`, String(error));
      }
    }
    return rows;
  }

  private async targetCustomFields(
    fields: FieldTypeChange[],
    unresolved: DependencyIssue[]
  ): Promise<Map<string, ResolvedMetadata>> {
    const names = fields
      .map((field) => this.customFieldName(field.fullName))
      .filter((name): name is CustomFieldName => Boolean(name));
    const entities = await this.entityDefinitions(
      'QualifiedApiName',
      names.map((name) => name.objectName)
    );
    const entityIdByName = new Map(
      entities.map((entity) => [entity.QualifiedApiName, entity.DurableId])
    );
    const objectNameByEntityId = new Map(
      entities.map((entity) => [
        this.salesforceIdKey(entity.DurableId),
        entity.QualifiedApiName,
      ])
    );
    const tableIds = names
      .map((name) => entityIdByName.get(name.objectName))
      .filter((id): id is string => Boolean(id));
    if (!tableIds.length) return new Map();
    const definitions = (
      await Promise.all(
        names.map(async (name) => {
          const tableId = entityIdByName.get(name.objectName);
          if (!tableId) return [];
          const where = {
            EntityDefinitionId: tableId,
            QualifiedApiName: name.fieldName,
          };
          this.diagnostic('FieldDefinition query', {
            fullName: name.fullName,
            where,
          });
          const result = (await Promise.resolve(
            this.conn.tooling
              .sobject('FieldDefinition')
              .select(
                'DurableId, EntityDefinitionId, NamespacePrefix, QualifiedApiName'
              )
              .where(where)
          ).catch((error: unknown) => {
            unresolved.push({
              fieldName: name.fullName,
              message: `Unable to query CustomField ${name.fullName}: ${String(
                error
              )}`,
            });
            return [];
          })) as unknown as ToolingFieldDefinitionRow[];
          this.diagnostic('FieldDefinition result', {
            fullName: name.fullName,
            rows: result,
          });
          return result;
        })
      )
    ).flat();
    const metadata = new Map<string, ResolvedMetadata>();
    for (const definition of definitions) {
      const objectName = objectNameByEntityId.get(
        this.salesforceIdKey(definition.EntityDefinitionId)
      );
      const id = definition.DurableId.split('.').at(-1);
      if (!objectName || !id?.startsWith('00N')) continue;
      const fullName = `${objectName}.${definition.QualifiedApiName}`;
      const value = {
        id,
        fullName,
        managed: Boolean(definition.NamespacePrefix),
      };
      metadata.set(id, value);
      metadata.set(fullName, value);
    }
    this.diagnostic('Resolved CustomField full names', [
      ...new Set([...metadata.values()].map((item) => item.fullName)),
    ]);
    const result = new Map<string, ResolvedMetadata>();
    for (const name of names) {
      const item = metadata.get(name.fullName);
      if (item) result.set(name.fullName, item);
    }
    return result;
  }

  private async customFieldsByIds(
    ids: string[]
  ): Promise<Map<string, ResolvedMetadata>> {
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) return new Map();
    this.diagnostic('Dependent CustomField query', {
      where: { Id: uniqueIds },
    });
    const rows = (await this.conn.tooling
      .sobject('CustomField')
      .select('Id, DeveloperName, NamespacePrefix, TableEnumOrId')
      .where({ Id: uniqueIds })) as unknown as ToolingCustomFieldRow[];
    this.diagnostic('Dependent CustomField result', rows);
    const entities = await this.entityDefinitions(
      'DurableId',
      rows.map((row) => row.TableEnumOrId)
    );
    return this.customFieldMetadata(rows, entities);
  }

  private async entityDefinitions(
    field: 'DurableId' | 'QualifiedApiName',
    values: string[]
  ): Promise<EntityDefinitionRow[]> {
    const uniqueValues = [...new Set(values)];
    if (!uniqueValues.length) return [];
    const where = { [field]: uniqueValues };
    this.diagnostic('EntityDefinition query', { where });
    const rows = (await this.conn.tooling
      .sobject('EntityDefinition')
      .select('DurableId, QualifiedApiName')
      .where(where)) as unknown as EntityDefinitionRow[];
    this.diagnostic('EntityDefinition result', rows);
    return rows;
  }

  private customFieldMetadata(
    rows: ToolingCustomFieldRow[],
    entities: EntityDefinitionRow[]
  ): Map<string, ResolvedMetadata> {
    const objectNameById = new Map(
      entities.map((entity) => [
        this.salesforceIdKey(entity.DurableId),
        entity.QualifiedApiName,
      ])
    );
    const result = new Map<string, ResolvedMetadata>();
    for (const row of rows) {
      const objectName = objectNameById.get(
        this.salesforceIdKey(row.TableEnumOrId)
      );
      if (!objectName) continue;
      const fieldName = `${
        row.NamespacePrefix ? `${row.NamespacePrefix}__` : ''
      }${row.DeveloperName}__c`;
      const fullName = `${objectName}.${fieldName}`;
      const value = {
        id: row.Id,
        fullName,
        managed: Boolean(row.NamespacePrefix),
      };
      result.set(row.Id, value);
      result.set(row.Id.slice(0, 15), value);
      result.set(fullName, value);
    }
    return result;
  }

  private customFieldName(fullName: string): CustomFieldName | undefined {
    const separator = fullName.indexOf('.');
    if (separator < 1) return undefined;
    const objectName = fullName.slice(0, separator);
    const fieldName = fullName.slice(separator + 1);
    if (!fieldName.endsWith('__c')) return undefined;
    return {
      fullName,
      objectName,
      fieldName,
    };
  }

  private diagnostic(label: string, value: unknown): void {
    this.diagnostics?.push(`${label}: ${JSON.stringify(value)}`);
  }

  private dependencyQueryId(id: string): string {
    if (id.length !== 15) return id;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
    const suffix = [id.slice(0, 5), id.slice(5, 10), id.slice(10)].map(
      (chunk) => {
        let mask = 0;
        for (let index = 0; index < chunk.length; index++)
          if (/[A-Z]/.test(chunk[index])) mask |= 1 << index;
        return alphabet[mask];
      }
    );
    return id + suffix.join('');
  }

  private salesforceIdKey(value: string): string {
    return /^(?:00N|01I)[A-Za-z0-9]{12,15}$/.test(value)
      ? value.slice(0, 15)
      : value;
  }

  private async metadata(type: string): Promise<Map<string, ResolvedMetadata>> {
    const cached = this.metadataByType.get(type);
    if (cached) return cached;
    const result = new Map<string, ResolvedMetadata>();
    try {
      for (const item of await this.conn.metadata.list({ type })) {
        if (!item.id || !item.fullName) continue;
        const value = {
          id: item.id,
          fullName: item.fullName,
          managed: Boolean(item.namespacePrefix),
        };
        result.set(item.id, value);
        result.set(item.id.slice(0, 15), value);
        result.set(item.fullName, value);
      }
    } catch {
      // The caller reports individual dependency ids as unresolved.
    }
    this.metadataByType.set(type, result);
    return result;
  }
}

function metadataInfo(
  filepath: string
): { type: string; fullName: string } | undefined {
  const normalized = filepath.replaceAll('\\', '/');
  const basename = path.posix.basename(normalized);
  const suffixes: Array<[RegExp, string]> = [
    [/\.cls$/, 'ApexClass'],
    [/\.trigger$/, 'ApexTrigger'],
    [/\.flow-meta\.xml$/, 'Flow'],
    [/\.flexipage-meta\.xml$/, 'FlexiPage'],
    [/\.layout-meta\.xml$/, 'Layout'],
    [/\.permissionset-meta\.xml$/, 'PermissionSet'],
    [/\.profile-meta\.xml$/, 'Profile'],
  ];
  for (const [suffix, type] of suffixes) {
    if (suffix.test(basename))
      return { type, fullName: basename.replace(suffix, '') };
  }
  const field = fieldFullName(normalized);
  if (field) return { type: 'CustomField', fullName: field };
  const fieldSet = normalized.match(
    /(?:^|\/)objects\/([^/]+)\/fieldSets\/([^/]+)\.fieldSet-meta\.xml$/
  );
  if (fieldSet)
    return { type: 'FieldSet', fullName: `${fieldSet[1]}.${fieldSet[2]}` };
  const validationRule = normalized.match(
    /\/objects\/([^/]+)\/validationRules\/([^/]+)\.validationRule-meta\.xml$/
  );
  if (validationRule)
    return {
      type: 'ValidationRule',
      fullName: `${validationRule[1]}.${validationRule[2]}`,
    };
  const listView = normalized.match(
    /\/objects\/([^/]+)\/listViews\/([^/]+)\.listView-meta\.xml$/
  );
  if (listView)
    return { type: 'ListView', fullName: `${listView[1]}.${listView[2]}` };
  const report = normalized.match(/\/reports\/(.+)\.report-meta\.xml$/);
  if (report) return { type: 'Report', fullName: report[1] };
  return undefined;
}

function constantFormula(xml: string): string {
  const type = xml.match(/<type>([^<]+)<\/type>/)?.[1];
  switch (type) {
    case 'Checkbox':
      return 'false';
    case 'Date':
      return 'DATE(2000, 1, 1)';
    case 'DateTime':
      return 'DATETIMEVALUE(&quot;2000-01-01 00:00:00&quot;)';
    case 'Text':
      return '&quot;&quot;';
    default:
      return '0';
  }
}

function countRollupSummary(xml: string): string {
  return xml
    .replace(/^[ \t]*<summarizedField>[^<]*<\/summarizedField>\r?\n?/gm, '')
    .replace(
      /<summaryOperation>[^<]*<\/summaryOperation>/,
      '<summaryOperation>count</summaryOperation>'
    );
}

function transformFieldSetReference(
  filepath: string,
  content: string,
  fullName: string,
  selectedFieldNames: string[],
  reviews: ManualReview[]
): string {
  const objectName = fullName.split('.')[0];
  const selected = new Set(selectedFieldNames);
  const selectedTerminals = new Set(
    selectedFieldNames.map((fieldName) => fieldName.split('.').at(-1) ?? '')
  );
  // fast-xml-parser reports offsets in normalized XML, so map them back after CRLF collapse.
  const originalOffsets: number[] = [0];
  let originalIndex = 0;
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === '\r' && content[index + 1] === '\n') {
      originalIndex += 2;
      index += 1;
    } else {
      originalIndex += 1;
    }
    originalOffsets.push(originalIndex);
  }
  const fieldSetParser = new XMLParser({
    captureMetaData: true,
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: false,
  });
  const parsed = fieldSetParser.parse(content) as FieldSetXml;
  const fieldSet = parsed.FieldSet;
  if (!fieldSet) return content;
  const metadataSymbol = XMLParser.getMetaDataSymbol() as symbol;
  const removals: Array<{ start: number; end: number }> = [];
  const relationshipPaths = new Set<string>();
  for (const collection of [
    fieldSet.availableFields,
    fieldSet.displayedFields,
  ]) {
    for (const item of array(collection)) {
      const value = item.field;
      if (typeof value !== 'string') continue;
      const fieldPath = value.trim();
      const segments = fieldPath.split('.');
      if (segments.length === 1) {
        const { startIndex, endIndex } = item[metadataSymbol] ?? {};
        if (
          selected.has(`${objectName}.${fieldPath}`) &&
          startIndex !== undefined &&
          endIndex !== undefined
        ) {
          removals.push({
            start: originalOffsets[startIndex],
            end: originalOffsets[endIndex],
          });
        }
        continue;
      }
      if (
        selectedTerminals.has(segments[segments.length - 1]) ||
        segments
          .slice(0, -1)
          .some(
            (segment) =>
              segment.endsWith('__r') &&
              selectedTerminals.has(segment.replace(/__r$/, '__c'))
          )
      )
        relationshipPaths.add(fieldPath);
    }
  }
  for (const value of relationshipPaths) {
    reviews.push({
      path: filepath,
      reason: `FieldSet relationship path requires manual review (${objectName}: ${value})`,
    });
  }
  let transformed = content;
  for (const range of removals.sort((left, right) => right.start - left.start))
    transformed =
      transformed.slice(0, range.start) + transformed.slice(range.end);
  return transformed;
}

function transformReference(
  filepath: string,
  content: string,
  tokens: string[],
  reviews: ManualReview[],
  type: string
): string {
  if (type === 'FlexiPage') {
    return content.replace(
      /<itemInstances>[\s\S]*?<\/itemInstances>\s*/g,
      (item) => (tokens.some((token) => item.includes(token)) ? '' : item)
    );
  }
  if (type === 'CustomField' && /<formula[\s>]/.test(content)) {
    return content.replace(
      /<formula(?:\s[^>]*)?>[\s\S]*?<\/formula>/,
      `<formula>${constantFormula(content)}</formula>`
    );
  }
  const lines = content.split('\n');
  const filtered = lines.filter(
    (line) => !tokens.some((token) => line.includes(token))
  );
  if (filtered.length !== lines.length) {
    reviews.push({
      path: filepath,
      reason:
        'XML lines containing field references were removed heuristically',
    });
  }
  return filtered.join('\n');
}

function componentFilepath(
  root: string,
  component: SourceComponent
): string | undefined {
  return [...component.walkContent(), component.content, component.xml]
    .filter((filepath): filepath is string => Boolean(filepath))
    .map((filepath) => path.relative(root, filepath).replaceAll('\\', '/'))
    .find((filepath) => {
      const info = metadataInfo(filepath);
      return (
        info?.type === component.type.name &&
        metadataKey(info.type, info.fullName) ===
          metadataKey(component.type.name, component.fullName)
      );
    });
}

async function writePreDeploySource(
  options: GenerateSourceDeltaOptions,
  preRoot: string,
  filepath: string,
  content: string,
  companionOverride?: string
): Promise<void> {
  await fs.outputFile(path.join(preRoot, filepath), content);
  if (filepath.endsWith('.cls') || filepath.endsWith('.trigger')) {
    const companionPath = `${filepath}-meta.xml`;
    const companion =
      companionOverride ??
      (await gitFile(options.root, options.from, companionPath));
    if (companion !== undefined)
      await fs.outputFile(path.join(preRoot, companionPath), companion);
  }
}

async function writeEmptyFlowReference(
  options: GenerateSourceDeltaOptions,
  preRoot: string,
  filepath: string,
  content: string,
  dependency: Dependency,
  apiVersion: string,
  prePackage: Manifest,
  flows: Set<string>,
  warnings: string[],
  hardBlockers: string[]
): Promise<boolean> {
  try {
    const metadata = (parser.parse(content) as FlowMetadataFile).Flow;
    if (!metadata?.label || !metadata.processType) {
      hardBlockers.push(
        `Unable to generate an empty Flow from Git: ${dependency.fullName}`
      );
      return false;
    }
    const flowApiVersion = metadata.apiVersion || apiVersion;
    if (!metadata.apiVersion)
      warnings.push(
        `${dependency.fullName}: Flow apiVersion was missing; using ${apiVersion}`
      );
    if (!['Flow', 'AutoLaunchedFlow'].includes(metadata.processType))
      warnings.push(
        `${dependency.fullName}: generated a best-effort empty Flow for processType ${metadata.processType}`
      );
    await writePreDeploySource(
      options,
      preRoot,
      filepath,
      emptyFlowXml({
        apiVersion: flowApiVersion,
        label: metadata.label,
        processType: metadata.processType,
      })
    );
    flows.add(dependency.fullName);
    addManifest(prePackage, 'Flow', dependency.fullName);
    return true;
  } catch (error) {
    hardBlockers.push(
      `Unable to generate an empty Flow from Git: ${dependency.fullName} - ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return false;
  }
}

// eslint-disable-next-line complexity
async function editReferences(
  options: GenerateSourceDeltaOptions,
  dependencies: Dependency[],
  source: Map<string, SourceComponent>,
  apiVersion: string,
  finalPackage: Manifest,
  prePackage: Manifest,
  flows: Set<string>,
  reviews: ManualReview[],
  warnings: string[],
  hardBlockers: string[],
  settings: {
    copyUnchanged?: boolean;
    filepaths?: Map<string, string>;
    contents?: Map<string, string>;
    companionContents?: Map<string, string>;
  } = {}
): Promise<Array<{ path: string; changed: boolean }>> {
  const preRoot = path.join(options.outputDirectory, 'preDeploy');
  const results: Array<{ path: string; changed: boolean }> = [];

  for (const dependency of dependencies) {
    if (dependency.managed) continue;
    if (dependency.restore !== false)
      addManifest(finalPackage, dependency.type, dependency.fullName);
    const component = source.get(
      metadataKey(dependency.type, dependency.fullName)
    );
    const filepath =
      settings.filepaths?.get(dependency.id) ??
      (component ? componentFilepath(options.root, component) : undefined);
    if (!filepath) {
      reviews.push({
        path: `${dependency.type}:${dependency.fullName}`,
        reason: 'A direct dependency uses an unsupported source format',
      });
      continue;
    }
    let content = settings.contents?.get(dependency.id);
    if (content === undefined)
      // eslint-disable-next-line no-await-in-loop
      content = await gitFile(options.root, options.from, filepath);
    if (content === undefined) continue;
    const info = metadataInfo(filepath);
    if (!info) {
      reviews.push({
        path: filepath,
        reason: 'A field reference was found in an unsupported metadata file',
      });
      continue;
    }
    if (info.type === 'Flow') {
      // eslint-disable-next-line no-await-in-loop
      const written = await writeEmptyFlowReference(
        options,
        preRoot,
        filepath,
        content,
        dependency,
        apiVersion,
        prePackage,
        flows,
        warnings,
        hardBlockers
      );
      if (written) results.push({ path: filepath, changed: true });
      continue;
    }
    if (info.type === 'ApexClass') {
      const result = stubApexMethods(content, dependency.fieldNames);
      const tokens = dependency.fieldNames.flatMap((fieldName) => [
        fieldName,
        fieldName.split('.')[1],
      ]);
      reviews.push(
        ...result.reviews.map((review) => ({
          path: filepath,
          line: review.line,
          reason: review.reason,
        }))
      );
      addManifest(prePackage, info.type, info.fullName);
      // eslint-disable-next-line no-await-in-loop
      await writePreDeploySource(
        options,
        preRoot,
        filepath,
        result.content,
        settings.companionContents?.get(dependency.id)
      );
      if (result.content === content && settings.copyUnchanged)
        warnings.push(
          `Reference could not be edited automatically: ${filepath}`
        );
      else if (tokens.some((token) => token && result.content.includes(token)))
        warnings.push(
          `Field reference remains after automatic editing: ${filepath}`
        );
      if (
        settings.copyUnchanged &&
        (result.content === content ||
          tokens.some((token) => token && result.content.includes(token)))
      )
        reviews.push({
          path: filepath,
          reason: 'Field references must be edited manually',
        });
      results.push({ path: filepath, changed: result.content !== content });
      continue;
    }
    if (info.type === 'ApexTrigger') {
      reviews.push({
        path: filepath,
        reason: 'Apex triggers are not edited automatically',
      });
      addManifest(prePackage, info.type, info.fullName);
      // eslint-disable-next-line no-await-in-loop
      await writePreDeploySource(
        options,
        preRoot,
        filepath,
        content,
        settings.companionContents?.get(dependency.id)
      );
      results.push({ path: filepath, changed: false });
      continue;
    }
    if (
      info.type === 'CustomField' &&
      (content.includes('<summaryOperation>') ||
        content.includes('<type>Summary</type>'))
    ) {
      const transformed = countRollupSummary(content);
      const tokens = dependency.fieldNames.flatMap((fieldName) => [
        fieldName,
        fieldName.split('.')[1],
      ]);
      if (tokens.some((token) => token && transformed.includes(token))) {
        warnings.push(
          `Field reference remains after automatic editing: ${filepath}`
        );
        if (settings.copyUnchanged)
          reviews.push({
            path: filepath,
            reason: 'Field references remain after automatic editing',
          });
      }
      if (transformed === content)
        warnings.push(
          `Reference could not be edited automatically: ${filepath}`
        );
      addManifest(prePackage, info.type, info.fullName);
      // eslint-disable-next-line no-await-in-loop
      await writePreDeploySource(
        options,
        preRoot,
        filepath,
        transformed,
        settings.companionContents?.get(dependency.id)
      );
      results.push({ path: filepath, changed: transformed !== content });
      continue;
    }
    const tokens = dependency.fieldNames.flatMap((fieldName) => [
      fieldName,
      fieldName.split('.')[1],
    ]);
    const transformed =
      info.type === 'FieldSet'
        ? transformFieldSetReference(
            filepath,
            content,
            info.fullName,
            dependency.fieldNames,
            reviews
          )
        : transformReference(filepath, content, tokens, reviews, info.type);
    if (transformed === content) {
      warnings.push(`Reference could not be edited automatically: ${filepath}`);
      if (settings.copyUnchanged) {
        reviews.push({
          path: filepath,
          reason: 'Field references must be edited manually',
        });
        addManifest(prePackage, info.type, info.fullName);
        // eslint-disable-next-line no-await-in-loop
        await writePreDeploySource(
          options,
          preRoot,
          filepath,
          transformed,
          settings.companionContents?.get(dependency.id)
        );
        results.push({ path: filepath, changed: false });
      }
      continue;
    }
    if (
      info.type !== 'FieldSet' &&
      tokens.some((token) => token && transformed.includes(token))
    ) {
      warnings.push(
        `Field reference remains after automatic editing: ${filepath}`
      );
      if (settings.copyUnchanged)
        reviews.push({
          path: filepath,
          reason: 'Field references remain after automatic editing',
        });
    }
    addManifest(prePackage, info.type, info.fullName);
    // eslint-disable-next-line no-await-in-loop
    await writePreDeploySource(
      options,
      preRoot,
      filepath,
      transformed,
      settings.companionContents?.get(dependency.id)
    );
    results.push({ path: filepath, changed: true });
  }
  return results;
}

function deploymentSteps(
  outputDirectory: string,
  hasPreDeploy: boolean,
  hasPrePostDestructive: boolean,
  hasPreDestructive: boolean,
  hasPostDestructive: boolean,
  flows: string[],
  targetOrg?: string
): DeploymentStep[] {
  const relative = (value: string) =>
    path.relative(process.cwd(), value) || '.';
  const steps: DeploymentStep[] = [];
  const orgFlag = targetOrg ? ` --target-org ${shellArgument(targetOrg)}` : '';
  const flowNames = flows
    .map((name) => `--name ${JSON.stringify(name)}`)
    .join(' ');
  if (hasPreDeploy) {
    const pre = relative(path.join(outputDirectory, 'preDeploy'));
    let command = `(cd ${JSON.stringify(
      pre
    )} && sf project deploy start --manifest package.xml${orgFlag}`;
    if (hasPrePostDestructive)
      command += ' --post-destructive-changes destructiveChangesPost.xml';
    steps.push({ command: `${command})`, title: 'Remove field references' });
  }
  if (flows.length) {
    steps.push({
      command: `sf kit flow delete${
        orgFlag || ' --target-org <org>'
      } --keep-latest-version ${flowNames}`,
      title: 'Delete old Flow versions',
    });
  }
  const deploy = relative(path.join(outputDirectory, 'deploy'));
  let deployCommand = `sf project deploy start --manifest ${JSON.stringify(
    path.join(deploy, 'package.xml')
  )}${orgFlag}`;
  if (hasPreDestructive)
    deployCommand += ` --pre-destructive-changes ${JSON.stringify(
      path.join(deploy, 'destructiveChangesPre.xml')
    )}`;
  if (hasPostDestructive)
    deployCommand += ` --post-destructive-changes ${JSON.stringify(
      path.join(deploy, 'destructiveChangesPost.xml')
    )}`;
  steps.push({
    command: deployCommand,
    title: 'Deploy changes',
  });
  return steps;
}

function dataBackupCommands(
  outputDirectory: string,
  fields: FieldTypeChange[],
  targetOrg?: string
): string[] {
  const fieldsByObject = new Map<string, Set<string>>();
  for (const field of fields) {
    const [objectName, fieldName] = field.fullName.split('.');
    if (!objectName || !fieldName) continue;
    const objectFields = fieldsByObject.get(objectName) ?? new Set<string>();
    objectFields.add(fieldName);
    fieldsByObject.set(objectName, objectFields);
  }
  const orgFlag = targetOrg
    ? ` --target-org ${shellArgument(targetOrg)}`
    : ' --target-org <org>';
  return [...fieldsByObject]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([objectName, fieldNames]) => {
      const query = `SELECT Id, ${[...fieldNames]
        .sort((a, b) => a.localeCompare(b))
        .join(', ')} FROM ${objectName}`;
      const output = path.relative(
        process.cwd(),
        path.join(outputDirectory, `backup-${objectName}.csv`)
      );
      return `sf kit data bulk query${orgFlag} --query ${JSON.stringify(
        query
      )} --csv-file ${JSON.stringify(output)}`;
    });
}

type ReferenceEditStep = {
  fieldName: string;
  paths: string[];
  from: string;
  outputDirectory: string;
};

function shellArgument(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

function referenceEditCommand(
  step: ReferenceEditStep,
  targetOrg?: string
): string {
  return [
    'sf kit source edit-references',
    `--from ${shellArgument(step.from)}`,
    `--field ${shellArgument(step.fieldName)}`,
    ...step.paths.map((filepath) => `--path ${shellArgument(filepath)}`),
    `--output-dir ${shellArgument(step.outputDirectory)}`,
    ...(targetOrg ? [`--target-org ${shellArgument(targetOrg)}`] : []),
  ].join(' ');
}

function fieldDependencyMarkdown(
  fields: FieldTypeChange[],
  dependencies: FieldDependency[],
  notes: string[],
  automaticEdits: Map<string, boolean>
): string {
  if (!fields.length) return '';
  const dependenciesByField = new Map<string, FieldDependency[]>();
  for (const dependency of dependencies) {
    for (const fieldName of dependency.fieldNames) {
      const items = dependenciesByField.get(fieldName) ?? [];
      items.push(dependency);
      dependenciesByField.set(fieldName, items);
    }
  }
  return [
    '<!-- field-dependencies -->',
    '## Direct field dependencies',
    '',
    'Compare these Tooling API results with the field usage in the target org. Auto-cleanup metadata is excluded.',
    'Edit status describes the generated file. Review it for any remaining references.',
    '',
    ...fields.flatMap(({ fullName, requiresRecreation }) => {
      const items = dependenciesByField.get(fullName) ?? [];
      return [
        `### \`${fullName}\``,
        '',
        ...items.map(
          ({ type, fullName: dependencyName, path: filepath, managed }) => {
            const edited = filepath ? automaticEdits.get(filepath) : undefined;
            let status = 'Manual review';
            if (!managed && filepath) {
              if (!requiresRecreation) status = 'Optional edit';
              else if (edited === true)
                status = 'Automatically edited in preDeploy';
              else if (edited === false)
                status = 'Copied to preDeploy for manual review';
            }
            return `- ${type} \`${dependencyName}\`${
              filepath ? ` (\`${filepath}\`)` : ''
            }${managed ? ' (managed)' : ''} — ${status}`;
          }
        ),
        ...(!items.length ? ['- No direct dependencies listed.'] : []),
        '',
      ];
    }),
    ...notes.map((note) => `- ${note}`),
    '<!-- /field-dependencies -->',
    '',
  ].join('\n');
}

function instructionMarker(
  name: string,
  value: string | ReferenceEditStep
): string {
  const encoded = encodeURIComponent(JSON.stringify(value)).replaceAll(
    '-',
    '%2D'
  );
  return `<!-- ${name} ${encoded} -->`;
}

function readInstructionMarker(value: string): unknown {
  try {
    return JSON.parse(decodeURIComponent(value)) as unknown;
  } catch {
    return undefined;
  }
}

function remainingReferenceEdits(
  markdown: string,
  paths: Set<string>,
  fields: Set<string>
): { steps: ReferenceEditStep[]; targetOrg?: string } {
  const marker = markdown.match(/^<!-- source-delta-target-org (.+) -->$/m);
  const storedOrg = marker && readInstructionMarker(marker[1]);
  const steps: ReferenceEditStep[] = [];
  for (const match of markdown.matchAll(/^<!-- reference-edit (.+) -->$/gm)) {
    const step = readInstructionMarker(match[1]) as
      | ReferenceEditStep
      | undefined;
    if (
      !step ||
      typeof step.fieldName !== 'string' ||
      typeof step.from !== 'string' ||
      typeof step.outputDirectory !== 'string' ||
      !Array.isArray(step.paths)
    )
      continue;
    const remainingPaths = step.paths.filter(
      (filepath) =>
        typeof filepath === 'string' &&
        !(fields.has(step.fieldName) && paths.has(filepath))
    );
    if (remainingPaths.length) steps.push({ ...step, paths: remainingPaths });
  }
  return {
    steps,
    targetOrg: typeof storedOrg === 'string' ? storedOrg : undefined,
  };
}

function deploymentInstructionsMarkdown(
  steps: DeploymentStep[],
  fields: FieldTypeChange[],
  outputDirectory: string,
  targetOrg?: string,
  dependencyMarkdown = '',
  optionalEdits: ReferenceEditStep[] = []
): string {
  const backupCommands = dataBackupCommands(
    outputDirectory,
    fields.filter((field) => field.requiresRecreation),
    targetOrg
  );
  const fieldList = fields.length
    ? fields.map(
        (field) =>
          `- \`${field.fullName}\` (\`${field.fromType}\` → \`${
            field.toType
          }\`)${
            field.requiresRecreation
              ? ' — delete and recreate (potential data loss)'
              : ''
          }`
      )
    : ['- None'];
  const backupStep = backupCommands.length
    ? [
        '## 1. Optional: Back up field data',
        '',
        'Run these commands before deployment if the existing values must be retained.',
        '',
        '```sh',
        ...backupCommands,
        '```',
        '',
      ]
    : [];
  const firstDeploymentStep = backupCommands.length ? 2 : 1;
  return [
    '# Deployment Instructions',
    '',
    ...(targetOrg
      ? [instructionMarker('source-delta-target-org', targetOrg), '']
      : []),
    '## Field type changes',
    '',
    ...fieldList,
    '',
    ...(dependencyMarkdown ? [dependencyMarkdown, ''] : []),
    ...(optionalEdits.length
      ? [
          '## Optional reference edits',
          '',
          'If references block a field type change, run the applicable commands from the project root. Review the generated preDeploy files and use the updated deployment instructions.',
          '',
          ...optionalEdits.flatMap((step) => [
            instructionMarker('reference-edit', step),
            '```sh',
            referenceEditCommand(step, targetOrg),
            '```',
            '',
          ]),
        ]
      : []),
    ...backupStep,
    'Run the deployment steps in order. Wait for each deployment and its source tracking to finish before starting the next command.',
    '',
    ...steps.flatMap((step, index) => [
      `## ${index + firstDeploymentStep}. ${step.title}`,
      '',
      '```sh',
      step.command,
      '```',
      '',
    ]),
    '## Optional test execution',
    '',
    'The generated deployment commands do not specify a test level. To run relevant Apex tests during deployment, add `--test-level RunRelevantTests` to the deployment command.',
    '',
  ].join('\n');
}

function preDeployPackageDirectory(preRoot: string, directory: string): string {
  const resolved = path.resolve(preRoot, directory);
  const relative = path.relative(preRoot, resolved);
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw new SfError(
      `Package directory must remain inside preDeploy: ${directory}`
    );
  return resolved;
}

// The orchestration is intentionally centralized so every generated manifest
// is written from the same analyzed state.
// eslint-disable-next-line complexity
export async function generateSourceDelta(
  options: GenerateSourceDeltaOptions
): Promise<SourceDeltaResult> {
  const dirty = await git(options.root, [
    'status',
    '--porcelain',
    '--untracked-files=no',
  ]);
  if (dirty) throw new SfError('Tracked files contain uncommitted changes');

  const outputDirectory = path.resolve(options.root, options.outputDirectory);
  const relativeOutput = path.relative(options.root, outputDirectory);
  if (
    !relativeOutput ||
    relativeOutput.startsWith(`..${path.sep}`) ||
    relativeOutput === '..' ||
    path.isAbsolute(relativeOutput)
  ) {
    throw new SfError(
      'The output directory must be a subdirectory of the Salesforce project'
    );
  }
  const deployRoot = path.join(outputDirectory, 'deploy');
  const preRoot = path.join(outputDirectory, 'preDeploy');
  for (const directory of options.packageDirectories)
    preDeployPackageDirectory(preRoot, directory.path);
  if (await fs.pathExists(outputDirectory)) {
    if (!options.force)
      throw new SfError(
        `Output directory already exists: ${outputDirectory}. Use --force to replace it.`
      );
    await fs.remove(outputDirectory);
  }
  await fs.ensureDir(deployRoot);
  const temporary = await fs.mkdtemp(
    path.join(options.root, '.kit-source-delta-')
  );
  const forceIgnorePath = path.join(options.root, '.forceignore');
  const forceIgnore = new ForceIgnore(
    (await fs.pathExists(forceIgnorePath)) ? forceIgnorePath : undefined
  );

  try {
    const packageDirectories = options.packageDirectories.map(
      (item) => item.path
    );
    const job = await sgd({
      from: options.from,
      to: 'HEAD',
      output: temporary,
      repo: options.root,
      source: packageDirectories,
      ignore: (await fs.pathExists(forceIgnorePath))
        ? forceIgnorePath
        : undefined,
      ignoreWhitespace: false,
      generateDelta: false,
      apiVersion: options.apiVersion
        ? Number.parseInt(options.apiVersion, 10)
        : undefined,
    });
    const packagePath = path.join(temporary, 'package', 'package.xml');
    const destructivePath = path.join(
      temporary,
      'destructiveChanges',
      'destructiveChanges.xml'
    );
    const packageData = parseManifest(
      (await fs.pathExists(packagePath))
        ? await fs.readFile(packagePath, 'utf8')
        : undefined
    );
    const destructiveData = parseManifest(
      (await fs.pathExists(destructivePath))
        ? await fs.readFile(destructivePath, 'utf8')
        : undefined
    );
    const version =
      options.apiVersion ??
      packageData.version ??
      destructiveData.version ??
      '66.0';
    const preDestructive: Manifest = new Map();
    const prePackage: Manifest = new Map();
    const warnings = job.warnings.map((warning) => warning.message);
    const hardBlockers: string[] = [];
    const manualReview: ManualReview[] = [];
    const diagnostics: string[] = [];
    const flows = new Set<string>();
    const fields = await detectFieldTypeChanges(options, forceIgnore);
    const recreate = new Set(
      fields
        .filter((field) => field.requiresRecreation)
        .map((field) => field.fullName)
    );
    const fieldDependencies: FieldDependency[] = [];
    const automaticEditResults = new Map<string, boolean>();
    const referenceCandidates = new Map<string, Set<string>>();
    const dependencyNotes = new Set<string>();

    for (const field of recreate)
      addManifest(preDestructive, 'CustomField', field);

    if (fields.length && !options.connection) {
      if (recreate.size)
        hardBlockers.push('--target-org is required for field recreation');
      if (fields.length > recreate.size)
        warnings.push(
          'Specify --target-org to check field dependencies and generate optional reference edits'
        );
      dependencyNotes.add(
        'Field dependencies were not checked. Specify --target-org to query the target org.'
      );
    }

    if (fields.length && options.connection) {
      const source = await sourceIndex(
        options.root,
        options.packageDirectories
      );
      const dependencyResolver = new DependencyResolver(
        options.connection,
        options.verbose ? diagnostics : undefined
      );
      const resolved = await dependencyResolver
        .resolve(fields)
        .catch((error: unknown) => ({
          dependencies: [],
          unresolved: fields.map(({ fullName: fieldName }) => ({
            fieldName,
            message: `Unable to resolve dependencies for ${fieldName}: ${String(
              error
            )}`,
          })),
        }));
      for (const { fieldName, message } of resolved.unresolved) {
        (recreate.has(fieldName) ? hardBlockers : warnings).push(message);
        dependencyNotes.add(message);
      }

      const isScheduledForDeletion = (dependency: Dependency) =>
        hasManifestMember(
          destructiveData.manifest,
          dependency.type,
          dependency.fullName
        );
      const revisionPaths = resolved.dependencies.some(
        (dependency) =>
          !autoCleanupTypes.has(dependency.type) &&
          isScheduledForDeletion(dependency)
      )
        ? await sourcePathsAtRevision(
            options.root,
            options.from,
            options.packageDirectories,
            forceIgnore
          )
        : new Map<string, string>();
      const dependencyFilepaths = new Map<string, string>();
      const automaticEdits: Dependency[] = [];
      for (const dependency of resolved.dependencies) {
        const { type, fullName, managed, fieldNames } = dependency;
        const key = metadataKey(type, fullName);
        const component = source.get(key);
        const scheduledForDeletion = isScheduledForDeletion(dependency);
        const requiredFields = fieldNames.filter((name) => recreate.has(name));
        if (autoCleanupTypes.has(type)) {
          if (
            requiredFields.length &&
            !managed &&
            component &&
            !scheduledForDeletion
          )
            addManifest(packageData.manifest, type, fullName);
          continue;
        }
        const filepath = component
          ? componentFilepath(options.root, component)
          : scheduledForDeletion
          ? revisionPaths.get(key)
          : undefined;
        const editablePath =
          filepath && !forceIgnore.denies(path.join(options.root, filepath))
            ? filepath
            : undefined;
        fieldDependencies.push({
          type,
          fullName,
          managed,
          fieldNames: fieldNames.sort(),
          path: editablePath,
        });

        if (requiredFields.length) {
          if (managed)
            hardBlockers.push(
              `Managed dependency cannot be changed: ${type}:${fullName}`
            );
          else {
            if (!component && !editablePath)
              hardBlockers.push(
                scheduledForDeletion
                  ? `Dependency cannot be loaded from Git revision ${options.from}: ${type}:${fullName}`
                  : `Dependency cannot be restored from Git: ${type}:${fullName}`
              );
            if (!component && editablePath)
              dependencyFilepaths.set(dependency.id, editablePath);
            automaticEdits.push({
              ...dependency,
              fieldNames: requiredFields,
              restore: !scheduledForDeletion,
            });
          }
        }

        const optionalFields = fieldNames.filter((name) => !recreate.has(name));
        if (!optionalFields.length) continue;
        if (managed || !editablePath) {
          const reason = managed
            ? 'Managed dependency requires review if it blocks a field type change'
            : 'Dependency has no editable project source path';
          manualReview.push({
            path: editablePath ?? `${type}:${fullName}`,
            reason,
          });
          dependencyNotes.add(
            `${type}:${fullName} (${optionalFields.join(', ')}) — ${reason}`
          );
          continue;
        }
        for (const fieldName of optionalFields) {
          const candidatePaths =
            referenceCandidates.get(fieldName) ?? new Set<string>();
          candidatePaths.add(editablePath);
          referenceCandidates.set(fieldName, candidatePaths);
        }
      }
      if (automaticEdits.length) {
        const edited = await editReferences(
          options,
          automaticEdits,
          source,
          version,
          packageData.manifest,
          prePackage,
          flows,
          manualReview,
          warnings,
          hardBlockers,
          { filepaths: dependencyFilepaths }
        );
        for (const item of edited)
          automaticEditResults.set(item.path, item.changed);
      }
    }

    fieldDependencies.sort(
      (a, b) =>
        a.type.localeCompare(b.type) || a.fullName.localeCompare(b.fullName)
    );
    const optionalEdits = [...referenceCandidates]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([fieldName, filepaths]): ReferenceEditStep => ({
          fieldName,
          paths: [...filepaths].sort(),
          from: options.from,
          outputDirectory: path.relative(options.root, outputDirectory),
        })
      );

    await fs.outputFile(
      path.join(deployRoot, 'package.xml'),
      manifestXml(packageData.manifest, version)
    );
    const hasPreDestructive = hasManifestMembers(preDestructive);
    const hasPostDestructive = hasManifestMembers(destructiveData.manifest);
    const hasPrePostDestructive = false;
    if (hasPreDestructive)
      await fs.outputFile(
        path.join(deployRoot, 'destructiveChangesPre.xml'),
        manifestXml(preDestructive, version)
      );
    if (hasPostDestructive)
      await fs.outputFile(
        path.join(deployRoot, 'destructiveChangesPost.xml'),
        manifestXml(destructiveData.manifest, version)
      );

    const hasPreDeploy =
      hasManifestMembers(prePackage) || hasPrePostDestructive;
    if (hasPreDeploy) {
      await fs.ensureDir(preRoot);
      for (const directory of options.packageDirectories) {
        // eslint-disable-next-line no-await-in-loop
        await fs.ensureDir(preDeployPackageDirectory(preRoot, directory.path));
      }
      await fs.outputFile(
        path.join(preRoot, 'package.xml'),
        manifestXml(prePackage, version)
      );
      const projectConfig = {
        packageDirectories: options.packageDirectories,
        sourceApiVersion: version,
      };
      await fs.outputJson(
        path.join(preRoot, 'sfdx-project.json'),
        projectConfig,
        {
          spaces: 2,
        }
      );
      if (await fs.pathExists(forceIgnorePath))
        await fs.copy(forceIgnorePath, path.join(preRoot, '.forceignore'));
    }

    const sortedFlows = [...flows].sort((a, b) => a.localeCompare(b));
    const instructionSteps = deploymentSteps(
      outputDirectory,
      hasPreDeploy,
      hasPrePostDestructive,
      hasPreDestructive,
      hasPostDestructive,
      sortedFlows,
      options.targetOrg
    );
    const deploySteps = instructionSteps.map((step) => step.command);
    const deploymentInstructions = path.join(
      outputDirectory,
      'deploymentInstructions.md'
    );
    await fs.outputFile(
      deploymentInstructions,
      deploymentInstructionsMarkdown(
        instructionSteps,
        fields,
        outputDirectory,
        options.targetOrg,
        fieldDependencyMarkdown(
          fields,
          fieldDependencies,
          [...dependencyNotes].sort(),
          automaticEditResults
        ),
        optionalEdits
      )
    );
    return {
      outputDirectory,
      deploymentInstructions,
      diagnostics,
      fieldTypeChanges: fields,
      fieldDependencies,
      optionalReferenceEditSteps: optionalEdits.map((step) =>
        referenceEditCommand(step, options.targetOrg)
      ),
      flows: sortedFlows,
      manualReview,
      warnings,
      hardBlockers: [...new Set(hardBlockers)],
      deploySteps,
      manifests: {
        package: path.join(deployRoot, 'package.xml'),
        preDestructive: hasPreDestructive
          ? path.join(deployRoot, 'destructiveChangesPre.xml')
          : undefined,
        postDestructive: hasPostDestructive
          ? path.join(deployRoot, 'destructiveChangesPost.xml')
          : undefined,
        preDeployPackage: hasPreDeploy
          ? path.join(preRoot, 'package.xml')
          : undefined,
        preDeployPostDestructive: hasPrePostDestructive
          ? path.join(preRoot, 'destructiveChangesPost.xml')
          : undefined,
      },
    };
  } finally {
    await fs.remove(temporary);
  }
}

function repositoryRelativePath(root: string, filepath: string): string {
  if (path.isAbsolute(filepath))
    throw new SfError(`Path must be relative to the project: ${filepath}`);
  const absolute = path.resolve(root, filepath);
  const relative = path.relative(root, absolute);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw new SfError(`Path must remain inside the project: ${filepath}`);
  return relative.replaceAll('\\', '/');
}

function isInPackageDirectory(
  filepath: string,
  packageDirectories: PackageDirectory[]
): boolean {
  return packageDirectories.some((directory) => {
    const relative = path.posix.relative(
      directory.path.replaceAll('\\', '/'),
      filepath
    );
    return (
      relative !== '..' &&
      !relative.startsWith('../') &&
      !path.posix.isAbsolute(relative)
    );
  });
}

async function readManifest(filepath: string): Promise<{
  manifest: Manifest;
  version?: string;
}> {
  return parseManifest(
    (await fs.pathExists(filepath))
      ? await fs.readFile(filepath, 'utf8')
      : undefined
  );
}

type EditInputSource = 'preDeploy' | 'revision' | 'workingTree';

async function readEditInput(
  root: string,
  preRoot: string,
  revision: string,
  filepath: string,
  source: EditInputSource
): Promise<string | undefined> {
  if (source === 'revision') return gitFile(root, revision, filepath);
  const absolute = path.join(source === 'preDeploy' ? preRoot : root, filepath);
  return (await fs.pathExists(absolute))
    ? fs.readFile(absolute, 'utf8')
    : undefined;
}

async function resolveEditInput(
  root: string,
  preRoot: string,
  revision: string,
  filepath: string,
  force: boolean
): Promise<{ content: string; source: EditInputSource } | undefined> {
  const sources: EditInputSource[] = force
    ? ['revision', 'workingTree']
    : ['preDeploy', 'revision', 'workingTree'];
  for (const source of sources) {
    // eslint-disable-next-line no-await-in-loop
    const content = await readEditInput(
      root,
      preRoot,
      revision,
      filepath,
      source
    );
    if (content !== undefined) return { content, source };
  }
  return undefined;
}

async function resolveCompanionInput(
  root: string,
  preRoot: string,
  revision: string,
  filepath: string,
  primarySource: EditInputSource
): Promise<string | undefined> {
  const sources: EditInputSource[] =
    primarySource === 'preDeploy'
      ? ['preDeploy', 'revision', 'workingTree']
      : primarySource === 'revision'
      ? ['revision', 'workingTree']
      : ['workingTree'];
  for (const source of sources) {
    // eslint-disable-next-line no-await-in-loop
    const content = await readEditInput(
      root,
      preRoot,
      revision,
      filepath,
      source
    );
    if (content !== undefined) return content;
  }
  return undefined;
}

// eslint-disable-next-line complexity
export async function editSourceReferences(
  options: EditSourceReferencesOptions
): Promise<SourceReferenceEditResult> {
  const dirty = await git(options.root, [
    'status',
    '--porcelain',
    '--untracked-files=no',
  ]);
  if (dirty) throw new SfError('Tracked files contain uncommitted changes');

  const outputDirectory = path.resolve(options.root, options.outputDirectory);
  const relativeOutput = path.relative(options.root, outputDirectory);
  if (
    !relativeOutput ||
    relativeOutput === '..' ||
    relativeOutput.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeOutput)
  )
    throw new SfError(
      'The output directory must be a subdirectory of the Salesforce project'
    );

  const deployRoot = path.join(outputDirectory, 'deploy');
  const preRoot = path.join(outputDirectory, 'preDeploy');
  const packagePath = path.join(deployRoot, 'package.xml');
  const preDestructivePath = path.join(deployRoot, 'destructiveChangesPre.xml');
  if (!(await fs.pathExists(packagePath)))
    throw new SfError(`A source delta package was not found: ${packagePath}`);

  for (const directory of options.packageDirectories)
    preDeployPackageDirectory(preRoot, directory.path);

  const forceIgnorePath = path.join(options.root, '.forceignore');
  const forceIgnore = new ForceIgnore(
    (await fs.pathExists(forceIgnorePath)) ? forceIgnorePath : undefined
  );
  const packageData = await readManifest(packagePath);
  const preDestructiveData = await readManifest(preDestructivePath);
  const prePackagePath = path.join(preRoot, 'package.xml');
  const prePackageData = await readManifest(prePackagePath);
  const prePostDestructivePath = path.join(
    preRoot,
    'destructiveChangesPost.xml'
  );
  const prePostDestructiveData = await readManifest(prePostDestructivePath);
  const postDestructivePath = path.join(
    deployRoot,
    'destructiveChangesPost.xml'
  );
  const postDestructiveData = await readManifest(postDestructivePath);
  const version =
    packageData.version ??
    preDestructiveData.version ??
    options.apiVersion ??
    '66.0';
  const selectedFields = [...new Set(options.fields)];

  const selectedPaths = [...new Set(options.paths)].map((filepath) =>
    repositoryRelativePath(options.root, filepath)
  );
  const source = await sourceIndex(options.root, options.packageDirectories);
  const dependencies: Dependency[] = [];
  const dependencyFilepaths = new Map<string, string>();
  const dependencyContents = new Map<string, string>();
  const companionContents = new Map<string, string>();
  const workingTreeFallbacks: string[] = [];
  const rollups: Array<{ type: string; fullName: string }> = [];
  for (const filepath of selectedPaths) {
    if (!isInPackageDirectory(filepath, options.packageDirectories))
      throw new SfError(`Path is outside packageDirectories: ${filepath}`);
    const absolute = path.join(options.root, filepath);
    if (forceIgnore.denies(absolute))
      throw new SfError(`Path is excluded by .forceignore: ${filepath}`);
    const info = metadataInfo(filepath);
    if (!info) throw new SfError(`Unsupported metadata path: ${filepath}`);
    // eslint-disable-next-line no-await-in-loop
    const input = await resolveEditInput(
      options.root,
      preRoot,
      options.from,
      filepath,
      Boolean(options.force)
    );
    if (!input)
      throw new SfError(
        `Path was not found in preDeploy, revision ${options.from}, or the working tree: ${filepath}`
      );
    const component = source.get(metadataKey(info.type, info.fullName));
    const resolvedPath = component
      ? componentFilepath(options.root, component)
      : undefined;
    // eslint-disable-next-line no-await-in-loop
    const existsAtHead = await fs.pathExists(absolute);
    if (existsAtHead && (!component || resolvedPath !== filepath))
      throw new SfError(
        `Metadata could not be resolved from path: ${filepath}`
      );
    const scheduledForDeletion = hasManifestMember(
      postDestructiveData.manifest,
      info.type,
      info.fullName
    );
    if (!component && !scheduledForDeletion && input.source !== 'preDeploy')
      throw new SfError(
        `Metadata was not found at HEAD and is not in deploy/destructiveChangesPost.xml: ${info.type}:${info.fullName}`
      );
    dependencyContents.set(filepath, input.content);
    if (input.source === 'workingTree') workingTreeFallbacks.push(filepath);
    if (filepath.endsWith('.cls') || filepath.endsWith('.trigger')) {
      // eslint-disable-next-line no-await-in-loop
      const companion = await resolveCompanionInput(
        options.root,
        preRoot,
        options.from,
        `${filepath}-meta.xml`,
        input.source
      );
      if (companion !== undefined) companionContents.set(filepath, companion);
    }
    if (
      info.type === 'CustomField' &&
      (input.content.includes('<summaryOperation>') ||
        input.content.includes('<type>Summary</type>'))
    )
      rollups.push(info);
    dependencies.push({
      id: filepath,
      type: info.type,
      fullName: info.fullName,
      managed: false,
      fieldNames: selectedFields,
      restore: !scheduledForDeletion,
    });
    dependencyFilepaths.set(filepath, filepath);
  }

  for (const rollup of rollups)
    removeManifest(
      prePostDestructiveData.manifest,
      rollup.type,
      rollup.fullName
    );

  const warnings: string[] = workingTreeFallbacks.map(
    (filepath) =>
      `Path was not found at revision ${options.from}; using working tree: ${filepath}`
  );
  const manualReview: ManualReview[] = [];
  const hardBlockers: string[] = [];
  const flows = new Set<string>(prePackageData.manifest.get('Flow') ?? []);
  const editOptions: GenerateSourceDeltaOptions = {
    root: options.root,
    packageDirectories: options.packageDirectories,
    from: options.from,
    outputDirectory,
    apiVersion: version,
  };
  const paths = await editReferences(
    editOptions,
    dependencies,
    source,
    version,
    packageData.manifest,
    prePackageData.manifest,
    flows,
    manualReview,
    warnings,
    hardBlockers,
    {
      copyUnchanged: true,
      filepaths: dependencyFilepaths,
      contents: dependencyContents,
      companionContents,
    }
  );
  if (hardBlockers.length) throw new SfError(hardBlockers.join('\n'));

  await fs.ensureDir(preRoot);
  await Promise.all(
    options.packageDirectories.map((directory) =>
      fs.ensureDir(preDeployPackageDirectory(preRoot, directory.path))
    )
  );
  await fs.outputFile(packagePath, manifestXml(packageData.manifest, version));
  await fs.outputFile(
    prePackagePath,
    manifestXml(prePackageData.manifest, version)
  );
  if (hasManifestMembers(prePostDestructiveData.manifest))
    await fs.outputFile(
      prePostDestructivePath,
      manifestXml(prePostDestructiveData.manifest, version)
    );
  else if (await fs.pathExists(prePostDestructivePath))
    await fs.remove(prePostDestructivePath);

  await fs.outputJson(
    path.join(preRoot, 'sfdx-project.json'),
    {
      packageDirectories: options.packageDirectories,
      sourceApiVersion: version,
    },
    { spaces: 2 }
  );
  if (await fs.pathExists(forceIgnorePath))
    await fs.copy(forceIgnorePath, path.join(preRoot, '.forceignore'));

  const fields = await detectFieldTypeChanges(editOptions, forceIgnore);
  const sortedFlows = [...flows].sort((a, b) => a.localeCompare(b));
  const hasPrePostDestructive = hasManifestMembers(
    prePostDestructiveData.manifest
  );
  const hasPreDestructive = hasManifestMembers(preDestructiveData.manifest);
  const hasPostDestructive = hasManifestMembers(postDestructiveData.manifest);
  const deploymentInstructions = path.join(
    outputDirectory,
    'deploymentInstructions.md'
  );
  const previousInstructions = (await fs.pathExists(deploymentInstructions))
    ? await fs.readFile(deploymentInstructions, 'utf8')
    : '';
  const dependencyMarkdown = previousInstructions.match(
    /<!-- field-dependencies -->[\s\S]*?<!-- \/field-dependencies -->/
  )?.[0];
  const previousEdits = remainingReferenceEdits(
    previousInstructions,
    new Set(paths.map((item) => item.path)),
    new Set(selectedFields)
  );
  const targetOrg = options.targetOrg ?? previousEdits.targetOrg;
  const instructionSteps = deploymentSteps(
    outputDirectory,
    true,
    hasPrePostDestructive,
    hasPreDestructive,
    hasPostDestructive,
    sortedFlows,
    targetOrg
  );
  const deploySteps = instructionSteps.map((step) => step.command);
  await fs.outputFile(
    deploymentInstructions,
    deploymentInstructionsMarkdown(
      instructionSteps,
      fields,
      outputDirectory,
      targetOrg,
      dependencyMarkdown,
      previousEdits.steps
    )
  );

  return {
    outputDirectory,
    deploymentInstructions,
    paths,
    manualReview,
    warnings: [...new Set(warnings)],
    deploySteps,
    manifests: {
      package: packagePath,
      preDestructive: hasPreDestructive ? preDestructivePath : undefined,
      postDestructive: hasPostDestructive ? postDestructivePath : undefined,
      preDeployPackage: prePackagePath,
      preDeployPostDestructive: hasPrePostDestructive
        ? prePostDestructivePath
        : undefined,
    },
  };
}
