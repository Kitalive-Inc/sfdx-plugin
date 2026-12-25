import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { Config, Parser } from '@oclif/core';
import { Org, SfProject } from '@salesforce/core';
import { TestContext } from '@salesforce/core/testSetup';
import { expect } from 'chai';
import fs from 'fs-extra';
import SourceDeltaCommand from '../src/commands/kit/source/delta.js';
import EditReferencesCommand from '../src/commands/kit/source/edit-references.js';
import {
  editSourceReferences,
  generateSourceDelta,
} from '../src/sourceDelta.js';

const fieldBefore = `<?xml version="1.0" encoding="UTF-8"?>
<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>Value__c</fullName>
    <label>Value</label>
    <type>Text</type>
    <length>80</length>
</CustomField>
`;

const fieldAfter = `<?xml version="1.0" encoding="UTF-8"?>
<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>Value__c</fullName>
    <label>Value</label>
    <type>Text</type>
    <formula>Account.Name</formula>
</CustomField>
`;

const relationshipField = (
  type: 'Lookup' | 'MasterDetail'
) => `<?xml version="1.0" encoding="UTF-8"?>
<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>Value__c</fullName>
    <label>Value</label>
    <referenceTo>Contact</referenceTo>
    <relationshipName>ValueContacts</relationshipName>
    <type>${type}</type>
</CustomField>
`;

type DependencyRow = {
  MetadataComponentId: string;
  MetadataComponentType: string;
  RefMetadataComponentId: string;
};

function sourceDeltaConnection(
  metadataList: (query: { type: string }) => Promise<any[]> = async () => [],
  dependencies: DependencyRow[] = [],
  onToolingQuery?: (
    type: string,
    where: Record<string, unknown>
  ) => unknown[] | void
): any {
  return {
    metadata: { list: metadataList },
    tooling: {
      sobject: (type: string) => ({
        select: () => ({
          where: async (where: Record<string, unknown>) => {
            const rows = onToolingQuery?.(type, where);
            if (rows) return rows;
            if (type === 'EntityDefinition')
              return [{ DurableId: 'Account', QualifiedApiName: 'Account' }];
            if (type === 'FieldDefinition')
              return [
                {
                  DurableId:
                    where.QualifiedApiName === 'Other__c'
                      ? 'Account.00N000000000002'
                      : where.QualifiedApiName === 'Third__c'
                      ? 'Account.00N000000000003'
                      : where.QualifiedApiName === 'Fourth__c'
                      ? 'Account.00N000000000004'
                      : 'Account.00N000000000001',
                  EntityDefinitionId: 'Account',
                  NamespacePrefix: null,
                  QualifiedApiName: where.QualifiedApiName,
                },
              ];
            if (type === 'CustomField')
              return [
                {
                  Id: '00N000000000001',
                  DeveloperName: 'Value',
                  NamespacePrefix: null,
                  TableEnumOrId: 'Account',
                },
              ];
            if (type === 'MetadataComponentDependency') return dependencies;
            return [];
          },
        }),
      }),
    },
  };
}

describe('source delta', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'kit-source-delta-test-'));
    await fs.outputJson(path.join(root, 'sfdx-project.json'), {
      packageDirectories: [{ path: 'force-app', default: true }],
      sourceApiVersion: '66.0',
    });
    await fs.outputFile(path.join(root, '.forceignore'), 'ignored/**\n');
    await fs.outputFile(
      path.join(
        root,
        'force-app/main/default/objects/Account/fields/Value__c.field-meta.xml'
      ),
      fieldBefore
    );
    await fs.outputFile(
      path.join(root, 'force-app/main/default/classes/UsesValue.cls'),
      'public class UsesValue {\n  public String value() {\n    return String.valueOf(Account.Value__c);\n  }\n}\n'
    );
    await fs.outputFile(
      path.join(root, 'force-app/main/default/classes/UsesValue.cls-meta.xml'),
      '<?xml version="1.0"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>66.0</apiVersion><status>Active</status></ApexClass>\n'
    );
    await fs.outputFile(
      path.join(root, 'force-app/main/default/classes/Unrelated.cls'),
      "public class Unrelated {\n  String Value__c = 'not a field reference';\n}\n"
    );
    await fs.outputFile(
      path.join(root, 'force-app/main/default/classes/Unrelated.cls-meta.xml'),
      '<?xml version="1.0"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>66.0</apiVersion><status>Active</status></ApexClass>\n'
    );
    await fs.outputFile(
      path.join(root, 'force-app/main/default/triggers/UsesValue.trigger'),
      'trigger UsesValue on Account (before insert) {\n  Schema.SObjectField field = Account.Value__c;\n}\n'
    );
    await fs.outputFile(
      path.join(
        root,
        'force-app/main/default/triggers/UsesValue.trigger-meta.xml'
      ),
      '<?xml version="1.0"?><ApexTrigger xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>66.0</apiVersion><status>Active</status></ApexTrigger>\n'
    );
    await fs.outputFile(
      path.join(
        root,
        'force-app/main/default/flexipages/Account.flexipage-meta.xml'
      ),
      `<?xml version="1.0"?><FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">
  <itemInstances><fieldInstance><fieldItem>Record.Value__c</fieldItem></fieldInstance></itemInstances>
  <masterLabel>Account</masterLabel>
</FlexiPage>\n`
    );
    await fs.outputFile(
      path.join(
        root,
        'force-app/main/default/layouts/Account-Account Layout.layout-meta.xml'
      ),
      `<?xml version="1.0"?><Layout xmlns="http://soap.sforce.com/2006/04/metadata"><layoutSections><layoutColumns><layoutItems><field>Value__c</field></layoutItems></layoutColumns></layoutSections></Layout>\n`
    );
    await fs.outputFile(
      path.join(root, 'force-app/main/default/flows/UsesValue.flow-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <apiVersion>66.0</apiVersion>
  <label>Uses Value</label>
  <processType>AutoLaunchedFlow</processType>
  <recordLookups>
    <name>Account</name>
    <filters><field>Value__c</field></filters>
    <object>Account</object>
  </recordLookups>
  <status>Active</status>
</Flow>\n`
    );
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: root,
    });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'before'], { cwd: root });
    await fs.outputFile(
      path.join(
        root,
        'force-app/main/default/objects/Account/fields/Value__c.field-meta.xml'
      ),
      fieldAfter
    );
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'after'], { cwd: root });
  });

  afterEach(async () => fs.remove(root));

  it('rejects an existing output directory unless force is specified', async () => {
    const outputDirectory = path.join(root, 'output');
    const marker = path.join(outputDirectory, 'old-result.txt');
    await fs.outputFile(marker, 'old');

    let error: unknown;
    try {
      await generateSourceDelta({
        root,
        packageDirectories: [{ path: 'force-app' }],
        from: 'HEAD~1',
        outputDirectory,
        apiVersion: '66.0',
      });
    } catch (caught) {
      error = caught;
    }

    expect((error as Error).message).to.include(
      'Output directory already exists'
    );
    expect(await fs.pathExists(marker)).to.equal(true);
  });

  it('recreates an existing output directory when force is specified', async () => {
    const outputDirectory = path.join(root, 'output');
    const marker = path.join(outputDirectory, 'old-result.txt');
    await fs.outputFile(marker, 'old');
    const connection = sourceDeltaConnection();

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory,
      apiVersion: '66.0',
      force: true,
      connection,
    });

    expect(await fs.pathExists(marker)).to.equal(false);
    expect(await fs.pathExists(result.manifests.package)).to.equal(true);
  });

  it('does not allow the project root to be used as the output directory', async () => {
    let error: unknown;
    try {
      await generateSourceDelta({
        root,
        packageDirectories: [{ path: 'force-app' }],
        from: 'HEAD~1',
        outputDirectory: root,
        apiVersion: '66.0',
        force: true,
      });
    } catch (caught) {
      error = caught;
    }

    expect((error as Error).message).to.equal(
      'The output directory must be a subdirectory of the Salesforce project'
    );
    expect(await fs.pathExists(path.join(root, 'sfdx-project.json'))).to.equal(
      true
    );
  });

  it('rejects when tracked files do not match HEAD', async () => {
    await fs.appendFile(
      path.join(
        root,
        'force-app/main/default/objects/Account/fields/Value__c.field-meta.xml'
      ),
      '\n'
    );

    let error: unknown;
    try {
      await generateSourceDelta({
        root,
        packageDirectories: [{ path: 'force-app' }],
        from: 'HEAD~1',
        outputDirectory: path.join(root, 'output'),
        apiVersion: '66.0',
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).to.be.instanceOf(Error);
    expect((error as Error).message).to.equal(
      'Tracked files contain uncommitted changes'
    );
  });

  it('omits destructive manifests and options when there are no deletions', async () => {
    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
    });

    expect(result.manifests.preDestructive).to.equal(undefined);
    expect(result.manifests.postDestructive).to.equal(undefined);
    expect(
      await fs.pathExists(
        path.join(root, 'output/deploy/destructiveChangesPre.xml')
      )
    ).to.equal(false);
    expect(
      await fs.pathExists(
        path.join(root, 'output/deploy/destructiveChangesPost.xml')
      )
    ).to.equal(false);
    expect(result.deploySteps).to.have.length(1);
    expect(result.deploySteps[0]).not.to.include('--test-level');
    expect(result.deploySteps[0]).not.to.include('--pre-destructive-changes');
    expect(result.deploySteps[0]).not.to.include('--post-destructive-changes');

    const instructions = await fs.readFile(
      result.deploymentInstructions,
      'utf8'
    );
    expect(instructions).not.to.include('--pre-destructive-changes');
    expect(instructions).not.to.include('--post-destructive-changes');
    expect(instructions).to.include(
      'add `--test-level RunRelevantTests` to the deployment command'
    );
  });

  for (const [fromType, toType] of [
    ['Lookup', 'MasterDetail'],
    ['MasterDetail', 'Lookup'],
  ] as const) {
    it(`does not recreate a field for ${fromType} to ${toType}`, async () => {
      const fieldPath = path.join(
        root,
        'force-app/main/default/objects/Account/fields/Value__c.field-meta.xml'
      );
      await fs.outputFile(fieldPath, relationshipField(fromType));
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['commit', '-qm', `change field to ${fromType}`], {
        cwd: root,
      });
      await fs.outputFile(fieldPath, relationshipField(toType));
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['commit', '-qm', `change field to ${toType}`], {
        cwd: root,
      });

      const result = await generateSourceDelta({
        root,
        packageDirectories: [{ path: 'force-app' }],
        from: 'HEAD~1',
        outputDirectory: path.join(root, 'output'),
        apiVersion: '66.0',
      });

      expect(result.fieldTypeChanges[0]).to.include({
        fromType,
        toType,
        requiresRecreation: false,
      });
      expect(result.warnings.join(' ')).to.include('Specify --target-org');
      expect(result.hardBlockers).to.deep.equal([]);
      expect(result.manifests.preDestructive).to.equal(undefined);
      expect(result.deploySteps).to.have.length(1);
    });
  }

  for (const [fromType, toType] of [
    ['Summary', 'Text'],
    ['Text', 'Summary'],
    ['Summary', 'Number'],
    ['Number', 'Summary'],
  ]) {
    it(`recreates a field for ${fromType} to ${toType}`, async () => {
      const fieldPath =
        'force-app/main/default/objects/Account/fields/Value__c.field-meta.xml';
      const fieldXml = (type: string): string => {
        if (type === 'Text') return fieldBefore;
        if (type === 'Number')
          return fieldBefore.replace(
            '<type>Text</type>\n    <length>80</length>',
            '<type>Number</type>\n    <precision>18</precision>\n    <scale>0</scale>'
          );
        return fieldBefore.replace(
          '<type>Text</type>\n    <length>80</length>',
          '<summaryForeignKey>Contact.AccountId</summaryForeignKey>\n    <summaryOperation>count</summaryOperation>\n    <type>Summary</type>'
        );
      };
      await fs.outputFile(path.join(root, fieldPath), fieldXml(fromType));
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['commit', '-qm', `change field to ${fromType}`], {
        cwd: root,
      });
      await fs.outputFile(path.join(root, fieldPath), fieldXml(toType));
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['commit', '-qm', `change field to ${toType}`], {
        cwd: root,
      });

      const result = await generateSourceDelta({
        root,
        packageDirectories: [{ path: 'force-app' }],
        from: 'HEAD~1',
        outputDirectory: path.join(root, 'output'),
        apiVersion: '66.0',
        connection: sourceDeltaConnection(),
      });

      expect(result.hardBlockers).to.deep.equal([]);
      expect(result.fieldTypeChanges).to.deep.equal([
        {
          fullName: 'Account.Value__c',
          fromType,
          toType,
          path: fieldPath,
          requiresRecreation: true,
          warning: `Account.Value__c: deleting and recreating the field can discard stored data (${fromType} -> ${toType})`,
        },
      ]);
      expect(
        await fs.readFile(result.manifests.preDestructive!, 'utf8')
      ).to.include('<members>Account.Value__c</members>');
      expect(await fs.readFile(result.manifests.package, 'utf8')).to.include(
        '<members>Account.Value__c</members>'
      );
      expect(
        result.deploySteps.some((step) =>
          step.includes('--pre-destructive-changes')
        )
      ).to.equal(true);
    });
  }

  it('detects a moved field and a changed formula return type, excluding additions and deletions', async () => {
    const fieldsDir = 'force-app/main/default/objects/Account/fields';
    const original = `${fieldsDir}/Value__c.field-meta.xml`;
    const moved = `second-app/main/default/objects/Account/fields/Value__c.field-meta.xml`;
    const formula = `${fieldsDir}/Other__c.field-meta.xml`;
    const removed = `${fieldsDir}/Removed__c.field-meta.xml`;
    await fs.outputFile(path.join(root, original), fieldBefore);
    await fs.outputFile(
      path.join(root, formula),
      fieldAfter.replaceAll('Value__c', 'Other__c')
    );
    await fs.outputFile(
      path.join(root, removed),
      fieldBefore.replaceAll('Value__c', 'Removed__c')
    );
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'baseline'], { cwd: root });
    await fs.remove(path.join(root, original));
    await fs.remove(path.join(root, removed));
    await fs.outputFile(
      path.join(root, moved),
      fieldBefore.replace('Text', 'Number')
    );
    await fs.outputFile(
      path.join(root, formula),
      fieldAfter.replaceAll('Value__c', 'Other__c').replace('Text', 'Number')
    );
    await fs.outputFile(
      path.join(root, fieldsDir, 'Added__c.field-meta.xml'),
      fieldBefore.replaceAll('Value__c', 'Added__c')
    );
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'convert fields'], { cwd: root });

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }, { path: 'second-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
    });
    expect(
      result.fieldTypeChanges.map(
        ({
          fullName,
          path: filepath,
          fromType,
          toType,
          requiresRecreation,
        }) => [fullName, filepath, fromType, toType, requiresRecreation]
      )
    ).to.deep.equal([
      [
        'Account.Other__c',
        formula,
        'Formula (Text)',
        'Formula (Number)',
        false,
      ],
      ['Account.Value__c', moved, 'Text', 'Number', false],
    ]);
    expect(result.manifests.preDestructive).to.equal(undefined);
    expect(await fs.readFile(result.manifests.package, 'utf8')).to.include(
      'Account.Value__c'
    );
    expect(
      await fs.readFile(result.manifests.postDestructive!, 'utf8')
    ).not.to.include('Account.Value__c');
  });

  it('generates optional commands for shared and deleted references alongside automatic edits', async () => {
    const fieldsDir = 'force-app/main/default/objects/Account/fields';
    const flexiPath =
      'force-app/main/default/flexipages/Account.flexipage-meta.xml';
    const classPath = 'force-app/main/default/classes/UsesValue.cls';
    for (const name of ['Other__c', 'Third__c', 'Fourth__c'])
      await fs.outputFile(
        path.join(root, fieldsDir, `${name}.field-meta.xml`),
        fieldBefore.replaceAll('Value__c', name)
      );
    const baselineClass = (
      await fs.readFile(path.join(root, classPath), 'utf8')
    ).replace(
      'String.valueOf(Account.Value__c)',
      'String.valueOf(Account.Value__c) + String.valueOf(Account.Other__c)'
    );
    await fs.outputFile(path.join(root, classPath), baselineClass);
    await fs.outputFile(
      path.join(root, fieldsDir, 'Value__c.field-meta.xml'),
      fieldBefore
    );
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'baseline'], { cwd: root });
    for (const name of ['Other__c', 'Third__c', 'Fourth__c'])
      await fs.outputFile(
        path.join(root, fieldsDir, `${name}.field-meta.xml`),
        fieldBefore.replaceAll('Value__c', name).replace('Text', 'Number')
      );
    await fs.outputFile(
      path.join(root, fieldsDir, 'Value__c.field-meta.xml'),
      fieldAfter
    );
    await fs.remove(path.join(root, flexiPath));
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'convert fields'], { cwd: root });

    const connection = sourceDeltaConnection(
      async ({ type }) => {
        if (type === 'ApexClass')
          return [
            { id: '01p000000000001', fullName: 'UsesValue' },
            {
              id: '01p000000000002',
              fullName: 'ManagedClass',
              namespacePrefix: 'pkg',
            },
          ];
        if (type === 'FlexiPage')
          return [{ id: '0M0000000000001', fullName: 'Account' }];
        return [];
      },
      [
        ...['1', '2', '3'].map((suffix) => ({
          MetadataComponentId: '01p000000000001',
          MetadataComponentType: 'ApexClass',
          RefMetadataComponentId: `00N00000000000${suffix}`,
        })),
        {
          MetadataComponentId: '0M0000000000001',
          MetadataComponentType: 'FlexiPage',
          RefMetadataComponentId: '00N000000000002',
        },
        {
          MetadataComponentId: '01p000000000002',
          MetadataComponentType: 'ApexClass',
          RefMetadataComponentId: '00N000000000002',
        },
      ],
      (type, where) => {
        if (
          type === 'MetadataComponentDependency' &&
          where.RefMetadataComponentId === '00N000000000004EAA'
        )
          throw new Error('Tooling API unavailable for Fourth');
      }
    );
    const options = {
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'test output'),
      targetOrg: 'production',
    };
    const result = await generateSourceDelta({ ...options, connection });
    expect(result.hardBlockers).to.deep.equal([]);
    expect(result.warnings.join(' ')).to.include(
      'Tooling API unavailable for Fourth'
    );
    expect(
      result.manualReview.some((review) => review.path.includes('ManagedClass'))
    ).to.equal(true);
    expect(
      result.fieldDependencies.find((item) => item.fullName === 'UsesValue')
        ?.fieldNames
    ).to.deep.equal([
      'Account.Other__c',
      'Account.Third__c',
      'Account.Value__c',
    ]);
    const [other, third] = result.optionalReferenceEditSteps;
    expect(result.optionalReferenceEditSteps).to.have.length(2);
    expect(other).to.include("--field 'Account.Other__c'");
    expect(other).to.include(`--path '${classPath}' --path '${flexiPath}'`);
    expect(third).to.include("--field 'Account.Third__c'");
    expect(third).to.include(`--path '${classPath}'`);
    expect(other.match(/--field/g)).to.have.length(1);
    expect(third.match(/--path/g)).to.have.length(1);
    expect(result.deploySteps.join(' ')).not.to.include('edit-references');
    expect(
      await fs.pathExists(
        path.join(options.outputDirectory, 'preDeploy', flexiPath)
      )
    ).to.equal(false);
    // Evaluate the generated quoting with the shell, then pass the resulting flags to the edit entry point.
    const command = other;
    const argv = execFileSync(
      'sh',
      ['-c', 'sf() { printf "%s\\0" "$@"; }; ' + command],
      { cwd: root }
    )
      .toString()
      .split('\0')
      .slice(3, -1);
    const { flags } = await Parser.parse(argv, {
      flags: EditReferencesCommand.flags,
    });
    expect(flags.path).to.deep.equal([classPath, flexiPath]);
    expect(flags['output-dir']).to.equal('test output');
    expect(flags['target-org']).to.equal(options.targetOrg);
    await editSourceReferences({
      root,
      packageDirectories: options.packageDirectories,
      from: flags.from,
      fields: flags.field,
      paths: [flexiPath],
      outputDirectory: flags['output-dir'],
    });
    const markdown = await fs.readFile(result.deploymentInstructions, 'utf8');
    expect(markdown).to.include(`### \`Account.Other__c\`

- ApexClass \`ManagedClass\` (managed) — Manual review
- ApexClass \`UsesValue\` (\`${classPath}\`) — Optional edit`);
    expect(markdown).to.include(`### \`Account.Value__c\`

- ApexClass \`UsesValue\` (\`${classPath}\`) — Automatically edited in preDeploy`);
    expect(markdown).to.include(third);
    expect(markdown).to.include(other.replace(` --path '${flexiPath}'`, ''));
    expect(markdown).not.to.include(other);
    expect(markdown).to.include("--target-org 'production'");
    expect(markdown).to.include('Remove field references');
    expect(await fs.readFile(result.manifests.package, 'utf8')).not.to.include(
      '<name>FlexiPage</name>'
    );
  });

  describe('org name in generated commands', () => {
    const context = new TestContext();
    const alias = "prod $review'東京";
    const username = 'resolved@example.test';

    for (const orgArgs of [
      ['--target-org', alias],
      [`--target-org=${alias}`],
      ['-o', alias],
      [],
    ]) {
      it(`preserves the org for ${orgArgs[0] ?? 'a default org'}`, async () => {
        const getConnection = context.SANDBOX.stub().returns(
          sourceDeltaConnection()
        );
        const create = context.SANDBOX.stub(Org, 'create').resolves({
          getUsername: () => username,
          getConnection,
        } as unknown as Org);
        const command = new SourceDeltaCommand(
          ['--from', 'HEAD~1', '--json', ...orgArgs],
          await Config.load({ root: process.cwd() })
        );
        command.project = {
          getPath: () => root,
          resolveProjectConfig: async () => ({
            packageDirectories: [{ path: 'force-app' }],
            sourceApiVersion: '66.0',
          }),
        } as unknown as SfProject;
        const result = await command.run();
        const orgInputs = create
          .getCalls()
          .map(
            (call) =>
              (call.args[0] as { aliasOrUsername?: string } | undefined)
                ?.aliasOrUsername
          );
        expect(orgInputs).to.include(orgArgs.length ? alias : undefined);
        expect(getConnection.calledOnce).to.equal(true);
        const deploy = result.deploySteps[0];
        const argv = execFileSync(
          'sh',
          ['-c', 'sf() { printf "%s\\0" "$@"; }; ' + deploy],
          { cwd: root }
        )
          .toString()
          .split('\0');
        expect(argv[argv.indexOf('--target-org') + 1]).to.equal(
          orgArgs.length ? alias : username
        );
      });
    }
  });

  it('generates only the post destructive manifest for Git deletions', async () => {
    await fs.remove(
      path.join(root, 'force-app/main/default/classes/Unrelated.cls')
    );
    await fs.remove(
      path.join(root, 'force-app/main/default/classes/Unrelated.cls-meta.xml')
    );
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'delete class'], { cwd: root });

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
    });

    expect(result.manifests.preDestructive).to.equal(undefined);
    expect(result.manifests.postDestructive).to.include(
      'deploy/destructiveChangesPost.xml'
    );
    expect(result.deploySteps).to.have.length(1);
    expect(result.deploySteps[0]).not.to.include('--test-level');
    expect(result.deploySteps[0]).not.to.include('--pre-destructive-changes');
    expect(result.deploySteps[0]).to.include('--post-destructive-changes');
    expect(
      await fs.readFile(result.manifests.postDestructive!, 'utf8')
    ).to.include('<members>Unrelated</members>');
  });

  it('finds a target field on a custom object with focused Tooling API queries', async () => {
    const fieldPath = path.join(
      root,
      'force-app/main/default/objects/MeterPurchace__c/fields/ConstructionAccountDept__c.field-meta.xml'
    );
    await fs.outputFile(fieldPath, fieldBefore);
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'add custom object field'], {
      cwd: root,
    });
    await fs.outputFile(fieldPath, fieldAfter);
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'change custom object field type'], {
      cwd: root,
    });
    const toolingQueries: Array<{
      type: string;
      where: Record<string, unknown>;
    }> = [];
    const connection = {
      metadata: {
        list: async ({ type }: { type: string }) => {
          if (type === 'CustomField')
            throw new Error('CustomField metadata.list must not be called');
          return [];
        },
      },
      tooling: {
        sobject: (type: string) => ({
          select: () => ({
            where: async (where: Record<string, unknown>) => {
              toolingQueries.push({ type, where });
              if (type === 'EntityDefinition')
                return [
                  {
                    DurableId: '01I000000000001',
                    QualifiedApiName: 'MeterPurchace__c',
                  },
                ];
              if (type === 'FieldDefinition')
                return [
                  {
                    DurableId: '01I000000000001.00N000000000002',
                    EntityDefinitionId: '01I000000000001AAA',
                    NamespacePrefix: null,
                    QualifiedApiName: 'ConstructionAccountDept__c',
                  },
                ];
              if (type === 'CustomField') return [];
              if (type === 'MetadataComponentDependency') return [];
              return [];
            },
          }),
        }),
      },
    } as any;

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
      verbose: true,
      connection,
    });

    expect(result.hardBlockers).to.deep.equal([]);
    expect(
      result.fieldTypeChanges.map((field) => field.fullName)
    ).to.deep.equal(['MeterPurchace__c.ConstructionAccountDept__c']);
    expect(toolingQueries).to.deep.include({
      type: 'EntityDefinition',
      where: { QualifiedApiName: ['MeterPurchace__c'] },
    });
    expect(toolingQueries).to.deep.include({
      type: 'FieldDefinition',
      where: {
        EntityDefinitionId: '01I000000000001',
        QualifiedApiName: 'ConstructionAccountDept__c',
      },
    });
    expect(result.diagnostics).to.deep.include(
      'EntityDefinition result: [{"DurableId":"01I000000000001","QualifiedApiName":"MeterPurchace__c"}]'
    );
    expect(result.diagnostics).to.deep.include(
      'Resolved CustomField full names: ["MeterPurchace__c.ConstructionAccountDept__c"]'
    );
  });

  it('generates edit-reference artifacts without empty destructive changes', async () => {
    const metadataTypes: string[] = [];
    const toolingQueries: Array<{
      type: string;
      where: Record<string, unknown>;
    }> = [];
    const metadataList = async ({ type }: { type: string }) => {
      metadataTypes.push(type);
      if (type === 'ApexClass')
        return [{ id: '01p000000000001', fullName: 'UsesValue' }];
      if (type === 'FlexiPage')
        return [{ id: '0M0000000000001', fullName: 'Account' }];
      return [];
    };
    const dependencies = [
      {
        MetadataComponentId: '01p000000000001',
        MetadataComponentType: 'ApexClass',
        RefMetadataComponentId: '00N000000000001AAA',
      },
      {
        MetadataComponentId: '0M0000000000001',
        MetadataComponentType: 'FlexiPage',
        RefMetadataComponentId: '00N000000000001AAA',
      },
    ];
    const connection = sourceDeltaConnection(
      metadataList,
      dependencies,
      (type, where) => {
        toolingQueries.push({ type, where });
      }
    );
    const result = await generateSourceDelta({
      root,
      packageDirectories: [
        { path: 'force-app', default: true },
        { path: 'other-app', default: false },
      ],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
      connection,
    });

    expect(result.fieldTypeChanges).to.deep.include({
      fullName: 'Account.Value__c',
      fromType: 'Text',
      toType: 'Formula',
      requiresRecreation: true,
      path: 'force-app/main/default/objects/Account/fields/Value__c.field-meta.xml',
      warning:
        'Account.Value__c: deleting and recreating the field can discard stored data (Text -> Formula)',
    });
    expect(metadataTypes).not.to.include('CustomField');
    expect(toolingQueries).to.deep.include({
      type: 'EntityDefinition',
      where: { QualifiedApiName: ['Account'] },
    });
    expect(toolingQueries).to.deep.include({
      type: 'FieldDefinition',
      where: { EntityDefinitionId: 'Account', QualifiedApiName: 'Value__c' },
    });
    expect(result.manualReview.some((item) => item.line === 2)).to.equal(true);
    const apex = await fs.readFile(
      path.join(
        root,
        'output/preDeploy/force-app/main/default/classes/UsesValue.cls'
      ),
      'utf8'
    );
    expect(apex).to.include('// FIELD-TYPE-CHANGE:');
    expect(apex).to.include('return null;');
    expect(
      await fs.pathExists(
        path.join(
          root,
          'output/preDeploy/force-app/main/default/classes/Unrelated.cls'
        )
      )
    ).to.equal(false);
    const flexiPage = await fs.readFile(
      path.join(
        root,
        'output/preDeploy/force-app/main/default/flexipages/Account.flexipage-meta.xml'
      ),
      'utf8'
    );
    expect(flexiPage).not.to.include('<itemInstances>');
    expect(
      result.manualReview.some((item) => item.path.includes('flexipages'))
    ).to.equal(false);
    expect(result.manifests.preDeployPostDestructive).to.equal(undefined);
    expect(
      await fs.pathExists(
        path.join(root, 'output/preDeploy/destructiveChangesPost.xml')
      )
    ).to.equal(false);
    expect(
      await fs.pathExists(path.join(root, 'output/preDeploy/other-app'))
    ).to.equal(true);
    const preProject = await fs.readJson(
      path.join(root, 'output/preDeploy/sfdx-project.json')
    );
    expect(preProject.packageDirectories).to.deep.equal([
      { path: 'force-app', default: true },
      { path: 'other-app', default: false },
    ]);
    const finalPackage = await fs.readFile(result.manifests.package, 'utf8');
    expect(finalPackage).to.include('<members>UsesValue</members>');
    expect(finalPackage).to.include('<members>Account</members>');
  });

  it('rejects a package directory outside preDeploy', async () => {
    const metadataList = async ({ type }: { type: string }) => {
      if (type === 'ApexClass')
        return [{ id: '01p000000000001', fullName: 'UsesValue' }];
      return [];
    };
    const connection = sourceDeltaConnection(metadataList, [
      {
        MetadataComponentId: '01p000000000001',
        MetadataComponentType: 'ApexClass',
        RefMetadataComponentId: '00N000000000001',
      },
    ]);

    let error: unknown;
    try {
      await generateSourceDelta({
        root,
        packageDirectories: [
          { path: 'force-app' },
          { path: '../outside-pre-deploy' },
        ],
        from: 'HEAD~1',
        outputDirectory: path.join(root, 'output'),
        apiVersion: '66.0',
        connection,
      });
    } catch (caught) {
      error = caught;
    }

    expect((error as Error).message).to.equal(
      'Package directory must remain inside preDeploy: ../outside-pre-deploy'
    );
    expect(
      await fs.pathExists(path.join(root, 'output/outside-pre-deploy'))
    ).to.equal(false);
  });

  it('decodes URL-encoded Layout members in package.xml', async () => {
    const layouts = [
      {
        filename: 'FictionalProject__c-(Internal)Sample Layout',
        member: 'FictionalProject__c-(Internal)Sample Layout',
      },
      {
        filename: 'demo_pkg__PurchaseItem__c-%28Internal%29Sample Layout',
        member: 'demo_pkg__PurchaseItem__c-(Internal)Sample Layout',
      },
      {
        filename: 'FictionalProject__c-%28v1%2E2%29Sample Layout',
        member: 'FictionalProject__c-(v1.2)Sample Layout',
      },
      {
        filename: 'FictionalProject__c-Sample%E3%83%BBDelivery Layout',
        member: 'FictionalProject__c-Sample・Delivery Layout',
      },
      {
        filename: 'FictionalProject__c-Literal%252E Layout',
        member: 'FictionalProject__c-Literal%252E Layout',
      },
      {
        filename: 'FictionalProject__c-100% Complete Layout',
        member: 'FictionalProject__c-100% Complete Layout',
      },
    ];
    for (const { filename } of layouts) {
      const filepath = path.join(
        root,
        'force-app/main/default/layouts',
        `${filename}.layout-meta.xml`
      );
      await fs.outputFile(
        filepath,
        '<Layout xmlns="http://soap.sforce.com/2006/04/metadata"/>\n'
      );
    }
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'add layouts'], { cwd: root });

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
    });
    const manifest = await fs.readFile(result.manifests.package, 'utf8');
    for (const { member } of layouts)
      expect(manifest).to.include(`<members>${member}</members>`);
    expect(manifest).not.to.include('%28');
    expect(manifest).not.to.include('%29');
    expect(manifest).not.to.include('%E3%83%BB');
  });

  it('omits Layout dependencies from suggestions while allowing explicit edits', async () => {
    const layouts = [
      { id: '0Rb000000000001', name: 'Account-(内部用)案件レイアウト' },
      { id: '0Rb000000000002', name: 'Account-(旧)案件レイアウト' },
    ].map((item) => ({
      ...item,
      filepath: `force-app/main/default/layouts/${item.name}.layout-meta.xml`,
      encodedName: item.name.replace('(', '%28').replace(')', '%29'),
    }));
    const [current, deleted] = layouts;
    const field =
      'force-app/main/default/objects/Account/fields/Value__c.field-meta.xml';
    for (const { filepath } of layouts)
      await fs.outputFile(
        path.join(root, filepath),
        '<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n' +
          '    <layoutItems><field>Value__c</field></layoutItems>\n' +
          '</Layout>\n'
      );
    await fs.outputFile(path.join(root, field), fieldBefore);
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'add layouts'], { cwd: root });
    await fs.outputFile(
      path.join(root, field),
      fieldBefore.replace('Text', 'Number')
    );
    await fs.remove(path.join(root, deleted.filepath));
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'convert field and delete layout'], {
      cwd: root,
    });
    const options = {
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
    };
    const connection = sourceDeltaConnection(
      async () =>
        layouts.map(({ id, encodedName }) => ({ id, fullName: encodedName })),
      layouts.map(({ id }) => ({
        MetadataComponentId: id,
        MetadataComponentType: 'Layout',
        RefMetadataComponentId: '00N000000000001',
      }))
    );

    const delta = await generateSourceDelta({ ...options, connection });
    expect(delta.manualReview).to.deep.equal([]);
    expect(delta.fieldDependencies).to.deep.equal([]);
    expect(delta.optionalReferenceEditSteps).to.deep.equal([]);
    const markdown = await fs.readFile(delta.deploymentInstructions, 'utf8');
    expect(markdown).not.to.include('Optional reference edits');
    for (const { name, encodedName } of layouts) {
      expect(markdown).not.to.include(name);
      expect(markdown).not.to.include(encodedName);
    }

    const edited = await editSourceReferences({
      ...options,
      fields: ['Account.Value__c'],
      paths: layouts.map(({ filepath }) => filepath),
    });
    expect(edited.paths).to.have.length(2);
    expect(edited.paths.every((item) => item.changed)).to.equal(true);
    const finalPackage = await fs.readFile(edited.manifests.package, 'utf8');
    expect(finalPackage).to.include(current.name);
    expect(finalPackage).not.to.include(deleted.name);
    expect(finalPackage).not.to.include(deleted.encodedName);
  });

  it('restores local auto-cleanup metadata without listing it as a dependency', async () => {
    const metadataList = async ({ type }: { type: string }) => {
      if (type === 'Layout')
        return [
          {
            id: '0Rb000000000001',
            fullName: 'Account-Account Layout',
          },
        ];
      return [];
    };
    let queryCount = 0;
    const connection = sourceDeltaConnection(
      metadataList,
      [
        {
          MetadataComponentId: '0Rb000000000001',
          MetadataComponentType: 'Layout',
          RefMetadataComponentId: '00N000000000001',
        },
        {
          MetadataComponentId: '00e000000000001',
          MetadataComponentType: 'Profile',
          RefMetadataComponentId: '00N000000000001',
        },
      ],
      (type) => {
        if (type === 'MetadataComponentDependency') queryCount += 1;
      }
    );
    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
      connection,
    });

    expect(queryCount).to.equal(1);
    expect(result.hardBlockers).to.deep.equal([]);
    expect(result.fieldDependencies).to.deep.equal([]);
    expect(result.optionalReferenceEditSteps).to.deep.equal([]);
    expect(result.manualReview).to.deep.equal([]);
    expect(result.manifests.preDeployPackage).to.equal(undefined);
    const finalPackage = await fs.readFile(result.manifests.package, 'utf8');
    const preDestructive = await fs.readFile(
      result.manifests.preDestructive!,
      'utf8'
    );
    expect(finalPackage).to.include(
      '<members>Account-Account Layout</members>'
    );
    expect(preDestructive).not.to.include(
      '<members>Account-Account Layout</members>'
    );
    expect(preDestructive).to.include('<members>Account.Value__c</members>');
  });

  it('does not restore an edited dependency scheduled for deletion', async () => {
    const flexiPath =
      'force-app/main/default/flexipages/Account.flexipage-meta.xml';
    execFileSync('git', ['rm', '-q', flexiPath], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'delete flexipage'], { cwd: root });
    const metadataList = async ({ type }: { type: string }) => {
      if (type === 'FlexiPage')
        return [{ id: '0M0000000000001', fullName: 'Account' }];
      return [];
    };
    const connection = sourceDeltaConnection(metadataList, [
      {
        MetadataComponentId: '0M0000000000001',
        MetadataComponentType: 'FlexiPage',
        RefMetadataComponentId: '00N000000000001',
      },
    ]);

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~2',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
      connection,
    });

    expect(result.hardBlockers).to.deep.equal([]);
    const preDeployFlexi = await fs.readFile(
      path.join(root, 'output/preDeploy', flexiPath),
      'utf8'
    );
    expect(preDeployFlexi).not.to.include('<itemInstances>');
    const deployPackage = await fs.readFile(result.manifests.package, 'utf8');
    expect(deployPackage).not.to.include('<name>FlexiPage</name>');
    const postDestructive = await fs.readFile(
      result.manifests.postDestructive!,
      'utf8'
    );
    expect(postDestructive).to.include('<members>Account</members>');
    expect(postDestructive).to.include('<name>FlexiPage</name>');
  });

  it('copies directly dependent Apex triggers without editing them', async () => {
    const metadataList = async ({ type }: { type: string }) => {
      if (type === 'ApexTrigger')
        return [{ id: '01q000000000001', fullName: 'UsesValue' }];
      return [];
    };
    const dependencies = [
      {
        MetadataComponentId: '01q000000000001',
        MetadataComponentType: 'ApexTrigger',
        RefMetadataComponentId: '00N000000000001',
      },
    ];
    const connection = sourceDeltaConnection(metadataList, dependencies);

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
      connection,
    });

    const triggerPath = path.join(
      root,
      'output/preDeploy/force-app/main/default/triggers/UsesValue.trigger'
    );
    expect((await fs.readFile(triggerPath, 'utf8')).trimEnd()).to.equal(
      (
        await fs.readFile(
          path.join(root, 'force-app/main/default/triggers/UsesValue.trigger'),
          'utf8'
        )
      ).trimEnd()
    );
    expect(
      result.manualReview.some(
        (review) =>
          review.path.endsWith('UsesValue.trigger') &&
          review.reason === 'Apex triggers are not edited automatically'
      )
    ).to.equal(true);
    const instructions = await fs.readFile(
      result.deploymentInstructions,
      'utf8'
    );
    expect(instructions).to.include('Copied to preDeploy for manual review');
    const prePackage = await fs.readFile(
      result.manifests.preDeployPackage!,
      'utf8'
    );
    expect(prePackage).to.include('<name>ApexTrigger</name>');
    expect(prePackage).to.include('<members>UsesValue</members>');
  });

  it('resolves historical Flow versions and merges their field references', async () => {
    const fieldsDirectory = path.join(
      root,
      'force-app/main/default/objects/Account/fields'
    );
    const valueFieldPath = path.join(
      fieldsDirectory,
      'Value__c.field-meta.xml'
    );
    const otherFieldPath = path.join(
      fieldsDirectory,
      'Other__c.field-meta.xml'
    );
    await fs.outputFile(valueFieldPath, fieldBefore);
    await fs.outputFile(
      otherFieldPath,
      fieldBefore.replaceAll('Value__c', 'Other__c')
    );
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'add Other__c'], { cwd: root });
    await fs.outputFile(valueFieldPath, fieldAfter);
    await fs.outputFile(
      otherFieldPath,
      fieldAfter.replaceAll('Value__c', 'Other__c')
    );
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'convert both fields'], {
      cwd: root,
    });

    const connection = sourceDeltaConnection(
      async ({ type }) =>
        type === 'Flow'
          ? [{ id: '301000000000003', fullName: 'UsesValue' }]
          : [],
      [
        {
          MetadataComponentId: '301Az00000fc68nIAA',
          MetadataComponentType: 'Flow',
          RefMetadataComponentId: '00N000000000001',
        },
        {
          MetadataComponentId: '301000000000002',
          MetadataComponentType: 'Flow',
          RefMetadataComponentId: '00N000000000002',
        },
        {
          MetadataComponentId: '301000000000003',
          MetadataComponentType: 'Flow',
          RefMetadataComponentId: '00N000000000002',
        },
      ],
      (type, where) => {
        if (type === 'Flow') {
          expect(where.Id).to.have.members([
            '301000000000002AAA',
            '301000000000003AAA',
            '301Az00000fc68nIAA',
          ]);
          return [
            { Id: '301Az00000fc68n', DefinitionId: '300000000000001AAA' },
            { Id: '301000000000002AAA', DefinitionId: '300000000000001' },
          ];
        }
        if (type === 'FlowDefinition') {
          expect(where).to.deep.equal({ Id: ['300000000000001AAA'] });
          return [{ Id: '300000000000001AAA', DeveloperName: 'UsesValue' }];
        }
      }
    );

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
      connection,
    });

    expect(result.hardBlockers).to.deep.equal([]);
    expect(result.fieldDependencies).to.deep.equal([
      {
        type: 'Flow',
        fullName: 'UsesValue',
        managed: false,
        fieldNames: ['Account.Other__c', 'Account.Value__c'],
        path: 'force-app/main/default/flows/UsesValue.flow-meta.xml',
      },
    ]);
    expect(result.flows).to.deep.equal(['UsesValue']);
  });

  it('reports managed Flow names and unresolved Flow version IDs', async () => {
    const connection = sourceDeltaConnection(
      async () => [],
      [
        {
          MetadataComponentId: '301000000000001AAA',
          MetadataComponentType: 'Flow',
          RefMetadataComponentId: '00N000000000001',
        },
        {
          MetadataComponentId: '301000000000002AAA',
          MetadataComponentType: 'Flow',
          RefMetadataComponentId: '00N000000000001',
        },
      ],
      (type) => {
        if (type === 'Flow')
          return [
            { Id: '301000000000001AAA', DefinitionId: '300000000000001AAA' },
          ];
        if (type === 'FlowDefinition')
          return [
            {
              Id: '300000000000001AAA',
              DeveloperName: 'UsesValue',
              NamespacePrefix: 'pkg',
            },
          ];
      }
    );

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
      connection,
    });

    expect(result.hardBlockers).to.have.members([
      'Managed dependency cannot be changed: Flow:pkg__UsesValue',
      'Unable to resolve Flow with id 301000000000002AAA (references Account.Value__c)',
    ]);
    expect(result.fieldDependencies).to.deep.equal([
      {
        type: 'Flow',
        fullName: 'pkg__UsesValue',
        managed: true,
        fieldNames: ['Account.Value__c'],
        path: undefined,
      },
    ]);
    expect(result.flows).to.deep.equal([]);
  });

  it('deploys an empty Flow version and keeps only the latest version', async () => {
    const metadataList = async ({ type }: { type: string }) => {
      if (type === 'Flow')
        return [{ id: '301000000000001', fullName: 'UsesValue' }];
      return [];
    };
    const connection = sourceDeltaConnection(
      metadataList,
      [
        {
          MetadataComponentId: '301000000000001',
          MetadataComponentType: 'Flow',
          RefMetadataComponentId: '00N000000000001',
        },
      ],
      (type) => {
        if (type === 'Flow') throw new Error('Tooling API unavailable');
      }
    );

    const result = await generateSourceDelta({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      outputDirectory: path.join(root, 'output'),
      apiVersion: '66.0',
      connection,
      verbose: true,
    });

    expect(result.hardBlockers).to.deep.equal([]);
    expect(result.diagnostics).to.include(
      'Flow query failed: "Error: Tooling API unavailable"'
    );
    const generated = await fs.readFile(
      path.join(
        root,
        'output/preDeploy/force-app/main/default/flows/UsesValue.flow-meta.xml'
      ),
      'utf8'
    );
    expect(generated).to.equal(`<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <apiVersion>66.0</apiVersion>
  <label>Uses Value</label>
  <processType>AutoLaunchedFlow</processType>
  <status>Draft</status>
</Flow>
`);
    const prePackage = await fs.readFile(
      result.manifests.preDeployPackage!,
      'utf8'
    );
    const finalPackage = await fs.readFile(result.manifests.package, 'utf8');
    expect(prePackage).to.include('<name>Flow</name>');
    expect(prePackage).to.include('<members>UsesValue</members>');
    expect(finalPackage).to.include('<members>UsesValue</members>');
    expect(result.flows).to.deep.equal(['UsesValue']);
    expect(result.deploySteps).to.have.length(3);
    expect(
      result.deploySteps.some((step) => step.includes('deactivate'))
    ).to.equal(false);
    expect(result.deploySteps[0]).to.include('preDeploy');
    expect(result.deploySteps[0]).not.to.include('--test-level');
    expect(result.deploySteps[1]).to.include('flow delete');
    expect(result.deploySteps[1]).to.include('--keep-latest-version');
    expect(result.deploySteps[2]).to.include('destructiveChangesPre.xml');
    expect(result.deploySteps[2]).not.to.include('--test-level');
    expect(result.deploySteps[2]).not.to.include('destructiveChangesPost.xml');
    expect(result.manifests.postDestructive).to.equal(undefined);
    expect(
      await fs.pathExists(
        path.join(root, 'output/deploy/destructiveChangesPost.xml')
      )
    ).to.equal(false);
    expect(result.deploymentInstructions).to.equal(
      path.join(root, 'output/deploymentInstructions.md')
    );
    const instructions = await fs.readFile(
      result.deploymentInstructions,
      'utf8'
    );
    expect(instructions).to.include('# Deployment Instructions');
    expect(instructions).to.include('## Field type changes');
    expect(instructions).to.include(
      '- `Account.Value__c` (`Text` → `Formula`)'
    );
    expect(instructions).to.include('## 1. Optional: Back up field data');
    expect(instructions).to.include('sf kit data bulk query');
    expect(instructions).to.include(
      '--query "SELECT Id, Value__c FROM Account"'
    );
    expect(instructions).to.include('backup-Account.csv');
    expect(instructions).to.include('## 2. Remove field references');
    expect(instructions).to.include('## 3. Delete old Flow versions');
    expect(instructions).to.include('## 4. Deploy changes');
    expect(instructions).not.to.include('Delete placeholder Flow versions');
    expect(instructions).to.include('## Optional test execution');
    expect(instructions).to.include(
      'add `--test-level RunRelevantTests` to the deployment command'
    );
    expect(instructions.match(/```sh/g) ?? []).to.have.length(4);
    expect(instructions).not.to.include('flow deactivate');
    expect(instructions).not.to.include('Manual review');
    result.deploySteps.forEach((step) => expect(instructions).to.include(step));
  });
});
