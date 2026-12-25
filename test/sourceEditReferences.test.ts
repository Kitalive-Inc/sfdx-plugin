import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { expect } from 'chai';
import fs from 'fs-extra';
import { editSourceReferences } from '../src/sourceDelta.js';

const packageXml = (
  members: string,
  type: string
) => `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
  <types>
    <members>${members}</members>
    <name>${type}</name>
  </types>
  <version>66.0</version>
</Package>
`;

describe('source edit references', () => {
  let root: string;
  const fieldPath =
    'force-app/main/default/objects/Line__c/fields/Value__c.field-meta.xml';
  const flexiPath =
    'force-app/main/default/flexipages/Account.flexipage-meta.xml';
  const summaryPath =
    'force-app/main/default/objects/Account/fields/Total__c.field-meta.xml';
  const layoutPath =
    'force-app/main/default/layouts/Account-Account Layout.layout-meta.xml';
  const fieldSetPath =
    'force-app/main/default/objects/Line__c/fieldSets/Details.fieldSet-meta.xml';

  beforeEach(async () => {
    root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'kit-source-edit-references-test-')
    );
    await fs.outputJson(path.join(root, 'sfdx-project.json'), {
      packageDirectories: [{ path: 'force-app', default: true }],
      sourceApiVersion: '66.0',
    });
    await fs.outputFile(path.join(root, '.forceignore'), 'ignored/**\n');
    await fs.outputFile(
      path.join(root, fieldPath),
      `<?xml version="1.0"?><CustomField xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>Value__c</fullName><label>Value</label><type>Text</type><length>80</length></CustomField>\n`
    );
    await fs.outputFile(
      path.join(root, flexiPath),
      `<?xml version="1.0"?><FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">
  <itemInstances><fieldInstance><fieldItem>Record.Value__c</fieldItem></fieldInstance></itemInstances>
  <masterLabel>Account</masterLabel>
</FlexiPage>\n`
    );
    await fs.outputFile(
      path.join(root, summaryPath),
      `<?xml version="1.0"?><CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
  <fullName>Total__c</fullName>
  <label>Total</label>
  <summarizedField>Line__c.Value__c</summarizedField>
  <summaryForeignKey>Line__c.Account__c</summaryForeignKey>
  <summaryOperation>sum</summaryOperation>
  <type>Summary</type>
</CustomField>\n`
    );
    await fs.outputFile(
      path.join(root, layoutPath),
      `<?xml version="1.0"?><Layout xmlns="http://soap.sforce.com/2006/04/metadata"><layoutSections /></Layout>\n`
    );
    await fs.outputFile(
      path.join(root, fieldSetPath),
      `<?xml version="1.0"?>
<FieldSet xmlns="http://soap.sforce.com/2006/04/metadata">
  <fullName>Details</fullName>
  <label>Details</label>
  <description><![CDATA[<displayedFields><field>Value__c</field></displayedFields>]]></description>
  <availableFields>
    <field>Value__c</field>
    <isRequired>true</isRequired>
  </availableFields>
  <availableFields><field>Other__c</field></availableFields>
  <availableFields><field>OtherOnly__c</field></availableFields>
  <availableFields><field>Related__r.Value__c</field></availableFields>
  <displayedFields><field>Value__c</field></displayedFields>
  <displayedFields><field>Value__cExtra</field></displayedFields>
  <!-- <availableFields><field>Value__c</field></availableFields> -->
</FieldSet>
`
    );
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: root,
    });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'before'], { cwd: root });
    await fs.outputFile(
      path.join(root, fieldPath),
      `<?xml version="1.0"?><CustomField xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>Value__c</fullName><label>Value</label><type>Text</type><formula>&quot;&quot;</formula></CustomField>\n`
    );
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'after'], { cwd: root });

    await fs.outputFile(
      path.join(root, 'output/deploy/package.xml'),
      packageXml('Line__c.Value__c', 'CustomField')
    );
    await fs.outputFile(
      path.join(root, 'output/deploy/destructiveChangesPre.xml'),
      packageXml('Line__c.Value__c', 'CustomField')
    );
    await fs.outputFile(
      path.join(root, 'output/preDeploy/destructiveChangesPost.xml'),
      packageXml('Account.Total__c', 'CustomField')
    );
  });

  afterEach(async () => fs.remove(root));

  it('adds explicitly selected metadata and converts rollups to count', async () => {
    const result = await editSourceReferences({
      root,
      packageDirectories: [{ path: 'force-app', default: true }],
      from: 'HEAD~1',
      fields: ['Line__c.Value__c'],
      paths: [flexiPath, summaryPath, layoutPath],
      outputDirectory: path.join(root, 'output'),
      targetOrg: 'production',
      apiVersion: '66.0',
    });

    const flexi = await fs.readFile(
      path.join(root, 'output/preDeploy', flexiPath),
      'utf8'
    );
    expect(flexi).not.to.include('<itemInstances>');
    const summary = await fs.readFile(
      path.join(root, 'output/preDeploy', summaryPath),
      'utf8'
    );
    expect(summary).not.to.include('<summarizedField>');
    expect(summary).to.include('<summaryOperation>count</summaryOperation>');
    expect(
      await fs.pathExists(
        path.join(root, 'output/preDeploy/destructiveChangesPost.xml')
      )
    ).to.equal(false);
    const prePackage = await fs.readFile(
      path.join(root, 'output/preDeploy/package.xml'),
      'utf8'
    );
    expect(prePackage).to.include('<members>Account</members>');
    expect(prePackage).to.include('<members>Account.Total__c</members>');
    expect(prePackage).to.include('<members>Account-Account Layout</members>');
    const deployPackage = await fs.readFile(
      path.join(root, 'output/deploy/package.xml'),
      'utf8'
    );
    expect(deployPackage).to.include('<members>Account</members>');
    expect(deployPackage).to.include('<members>Account.Total__c</members>');
    expect(result.warnings).to.include(
      `Reference could not be edited automatically: ${layoutPath}`
    );
    expect(result.manualReview).to.deep.include({
      path: layoutPath,
      reason: 'Field references must be edited manually',
    });
    expect(
      await fs.readFile(path.join(root, 'output/preDeploy', layoutPath), 'utf8')
    ).to.include('<layoutSections />');
    const instructions = await fs.readFile(
      result.deploymentInstructions,
      'utf8'
    );
    expect(instructions).to.include("--target-org 'production'");
    expect(instructions).to.include('Remove field references');
  });

  it('retains an org override after all reference edits', async () => {
    const outputDirectory = path.join(root, 'output');
    const instructionsPath = path.join(
      outputDirectory,
      'deploymentInstructions.md'
    );
    const steps = [
      {
        fieldName: 'Line__c.Other__c',
        paths: [flexiPath, summaryPath, layoutPath],
      },
      { fieldName: 'Line__c.Value__c', paths: [flexiPath] },
    ];
    await fs.outputFile(
      instructionsPath,
      [
        `<!-- source-delta-target-org ${encodeURIComponent(
          JSON.stringify('production')
        )} -->`,
        ...steps.map(
          (step) =>
            `<!-- reference-edit ${encodeURIComponent(
              JSON.stringify({
                ...step,
                from: 'HEAD~1',
                outputDirectory: 'output',
              })
            )} -->`
        ),
      ].join('\n')
    );
    const options = {
      root,
      outputDirectory,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
    };
    const first = await editSourceReferences({
      ...options,
      fields: ['Line__c.Value__c'],
      paths: [flexiPath],
    });
    expect(
      first.deploySteps.every((command) =>
        command.includes("--target-org 'production'")
      )
    ).to.equal(true);
    const updated = await fs.readFile(instructionsPath, 'utf8');
    expect(updated.match(/<!-- reference-edit /g)).to.have.length(1);
    expect(updated).to.include("--field 'Line__c.Other__c'");
    for (const filepath of [flexiPath, summaryPath, layoutPath])
      expect(updated).to.include(`--path '${filepath}'`);

    await editSourceReferences({
      ...options,
      paths: [summaryPath],
      fields: ['Line__c.Other__c'],
      targetOrg: 'override',
    });
    const partiallyEdited = await fs.readFile(instructionsPath, 'utf8');
    expect(partiallyEdited).to.include("--target-org 'override'");
    expect(partiallyEdited).not.to.include("--target-org 'production'");
    expect(partiallyEdited).not.to.include(`--path '${summaryPath}'`);
    const completed = await editSourceReferences({
      ...options,
      paths: [flexiPath, layoutPath],
      fields: ['Line__c.Other__c'],
    });
    expect(
      completed.deploySteps.every((command) =>
        command.includes("--target-org 'override'")
      )
    ).to.equal(true);
    expect(await fs.readFile(instructionsPath, 'utf8')).not.to.include(
      '<!-- reference-edit '
    );
    const rerun = await editSourceReferences({
      ...options,
      paths: [flexiPath],
      fields: ['Line__c.Other__c'],
    });
    expect(
      rerun.deploySteps.every((command) =>
        command.includes("--target-org 'override'")
      )
    ).to.equal(true);
  });

  it('removes exact fields from both FieldSet lists and preserves other references', async () => {
    const result = await editSourceReferences({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      fields: ['Line__c.Value__c', 'Other__c.OtherOnly__c'],
      paths: [fieldSetPath],
      outputDirectory: path.join(root, 'output'),
    });
    const edited = await fs.readFile(
      path.join(root, 'output/preDeploy', fieldSetPath),
      'utf8'
    );
    const metadataXml = edited.replace(
      /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g,
      ''
    );
    expect(metadataXml).not.to.include('<field>Value__c</field>');
    expect(edited).not.to.include('<isRequired>true</isRequired>');
    expect(edited).to.include('<field>Other__c</field>');
    expect(edited).to.include('<field>OtherOnly__c</field>');
    expect(edited).to.include('<field>Related__r.Value__c</field>');
    expect(edited).to.include('<field>Value__cExtra</field>');
    expect(edited).to.include(
      '<![CDATA[<displayedFields><field>Value__c</field></displayedFields>]]>'
    );
    expect(edited).to.include(
      '<!-- <availableFields><field>Value__c</field></availableFields> -->'
    );
    expect(result.paths).to.deep.equal([{ path: fieldSetPath, changed: true }]);
    expect(result.manualReview).to.deep.include({
      path: fieldSetPath,
      reason:
        'FieldSet relationship path requires manual review (Line__c: Related__r.Value__c)',
    });
    const prePackage = await fs.readFile(
      path.join(root, 'output/preDeploy/package.xml'),
      'utf8'
    );
    expect(prePackage).to.include('<name>FieldSet</name>');
    expect(prePackage).to.include('<members>Line__c.Details</members>');
    const deployPackage = await fs.readFile(
      path.join(root, 'output/deploy/package.xml'),
      'utf8'
    );
    expect(deployPackage).to.include('<name>FieldSet</name>');
    expect(deployPackage).to.include('<members>Line__c.Details</members>');
  });

  it('continues editing an existing pre-deploy file without force', async () => {
    await fs.outputFile(
      path.join(root, 'output/preDeploy', flexiPath),
      `<?xml version="1.0"?><FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">
  <description>previous edit</description>
  <itemInstances><fieldInstance><fieldItem>Record.Other__c</fieldItem></fieldInstance></itemInstances>
  <masterLabel>Account</masterLabel>
</FlexiPage>
`
    );

    const result = await editSourceReferences({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      fields: ['Line__c.Other__c'],
      paths: [flexiPath],
      outputDirectory: path.join(root, 'output'),
    });

    expect(result.paths).to.deep.equal([{ path: flexiPath, changed: true }]);
    const edited = await fs.readFile(
      path.join(root, 'output/preDeploy', flexiPath),
      'utf8'
    );
    expect(edited).to.include('<description>previous edit</description>');
    expect(edited).not.to.include('Record.Other__c');
  });

  it('resets an existing pre-deploy file from the revision with force', async () => {
    await fs.outputFile(
      path.join(root, 'output/preDeploy', flexiPath),
      'manual'
    );

    const result = await editSourceReferences({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      fields: ['Line__c.Value__c'],
      paths: [flexiPath],
      outputDirectory: path.join(root, 'output'),
      force: true,
    });

    expect(result.paths).to.deep.equal([{ path: flexiPath, changed: true }]);
    const edited = await fs.readFile(
      path.join(root, 'output/preDeploy', flexiPath),
      'utf8'
    );
    expect(edited).not.to.include('<itemInstances>');
    expect(edited).not.to.equal('manual');
  });

  it('edits source from the revision when the metadata is deleted at HEAD', async () => {
    execFileSync('git', ['rm', '-q', flexiPath], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'delete flexipage'], { cwd: root });
    await fs.outputFile(
      path.join(root, 'output/deploy/destructiveChangesPost.xml'),
      packageXml('Account', 'FlexiPage')
    );

    const result = await editSourceReferences({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~2',
      fields: ['Line__c.Value__c'],
      paths: [flexiPath],
      outputDirectory: path.join(root, 'output'),
    });

    expect(result.paths).to.deep.equal([{ path: flexiPath, changed: true }]);
    expect(
      await fs.readFile(path.join(root, 'output/preDeploy', flexiPath), 'utf8')
    ).not.to.include('<itemInstances>');
    const deployPackage = await fs.readFile(
      path.join(root, 'output/deploy/package.xml'),
      'utf8'
    );
    expect(deployPackage).not.to.include('<name>FlexiPage</name>');
    expect(result.manifests.postDestructive).to.equal(
      path.join(root, 'output/deploy/destructiveChangesPost.xml')
    );
  });

  it('rejects metadata absent from HEAD unless it is scheduled for deletion', async () => {
    execFileSync('git', ['rm', '-q', flexiPath], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'delete flexipage'], { cwd: root });

    let error: unknown;
    try {
      await editSourceReferences({
        root,
        packageDirectories: [{ path: 'force-app' }],
        from: 'HEAD~2',
        fields: ['Line__c.Value__c'],
        paths: [flexiPath],
        outputDirectory: path.join(root, 'output'),
      });
    } catch (caught) {
      error = caught;
    }

    expect((error as Error).message).to.include(
      'Metadata was not found at HEAD and is not in deploy/destructiveChangesPost.xml'
    );
  });

  it('allows fields outside the generated pre-destructive manifest', async () => {
    const result = await editSourceReferences({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      fields: ['Line__c.Other__c'],
      paths: [flexiPath],
      outputDirectory: path.join(root, 'output'),
    });

    expect(result.paths).to.deep.equal([{ path: flexiPath, changed: false }]);
  });

  it('supports a source delta without a pre-destructive manifest', async () => {
    await fs.remove(path.join(root, 'output/deploy/destructiveChangesPre.xml'));

    const result = await editSourceReferences({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      fields: ['Line__c.Value__c'],
      paths: [flexiPath],
      outputDirectory: path.join(root, 'output'),
    });

    expect(result.manifests.preDestructive).to.equal(undefined);
    expect(result.deploySteps.join('\n')).not.to.include(
      '--pre-destructive-changes'
    );
  });

  it('uses an untracked working-tree file when it is absent from the revision', async () => {
    const workingPath =
      'force-app/main/default/flexipages/Working.flexipage-meta.xml';
    await fs.outputFile(
      path.join(root, workingPath),
      `<?xml version="1.0"?><FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">
  <itemInstances><fieldInstance><fieldItem>Record.Value__c</fieldItem></fieldInstance></itemInstances>
  <masterLabel>Working</masterLabel>
</FlexiPage>
`
    );

    const result = await editSourceReferences({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD~1',
      fields: ['Line__c.Value__c'],
      paths: [workingPath],
      outputDirectory: path.join(root, 'output'),
    });

    expect(
      await fs.readFile(
        path.join(root, 'output/preDeploy', workingPath),
        'utf8'
      )
    ).not.to.include('<itemInstances>');
    expect(result.warnings).to.include(
      `Path was not found at revision HEAD~1; using working tree: ${workingPath}`
    );
  });

  it('preserves an existing pre-deploy companion file during cumulative editing', async () => {
    const triggerPath =
      'force-app/main/default/triggers/AccountTrigger.trigger';
    const companionPath = `${triggerPath}-meta.xml`;
    await fs.outputFile(
      path.join(root, triggerPath),
      'trigger AccountTrigger on Account (before insert) {}\n'
    );
    await fs.outputFile(
      path.join(root, companionPath),
      '<?xml version="1.0"?><ApexTrigger xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>66.0</apiVersion><status>Active</status></ApexTrigger>\n'
    );
    execFileSync('git', ['add', triggerPath, companionPath], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'add trigger'], { cwd: root });
    const existingCompanion =
      '<?xml version="1.0"?><ApexTrigger xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>65.0</apiVersion><status>Inactive</status></ApexTrigger>\n';
    await fs.outputFile(
      path.join(root, 'output/preDeploy', triggerPath),
      'trigger AccountTrigger on Account (before insert) { // previous edit\n}\n'
    );
    await fs.outputFile(
      path.join(root, 'output/preDeploy', companionPath),
      existingCompanion
    );

    await editSourceReferences({
      root,
      packageDirectories: [{ path: 'force-app' }],
      from: 'HEAD',
      fields: ['Line__c.Other__c'],
      paths: [triggerPath],
      outputDirectory: path.join(root, 'output'),
    });

    expect(
      await fs.readFile(
        path.join(root, 'output/preDeploy', companionPath),
        'utf8'
      )
    ).to.equal(existingCompanion);
  });
});
