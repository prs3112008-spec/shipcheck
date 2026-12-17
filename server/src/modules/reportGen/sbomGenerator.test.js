import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPackagePurl, generateCycloneDxSbom } from './sbomGenerator.js';

test('buildPackagePurl properly encodes scoped npm, PyPI, and Maven PURLs', () => {
  assert.equal(
    buildPackagePurl({ ecosystem: 'npm', name: '@babel/core', version: '7.24.0' }),
    'pkg:npm/%40babel/core@7.24.0'
  );
  assert.equal(
    buildPackagePurl({ ecosystem: 'pypi', name: 'Django', version: '5.0.2' }),
    'pkg:pypi/django@5.0.2'
  );
  assert.equal(
    buildPackagePurl({ ecosystem: 'maven', name: 'org.apache.logging.log4j:log4j-core', version: '2.22.1' }),
    'pkg:maven/org.apache.logging.log4j/log4j-core@2.22.1'
  );
});

test('generateCycloneDxSbom returns valid CycloneDX 1.5 with vulnerabilities and bom-refs', () => {
  const sbom = generateCycloneDxSbom({
    project_name: 'CloudPulse API',
    report_json: {
      meta: {
        dependencies_inventory: [
          { ecosystem: 'npm', name: '@scope/auth-lib', version: '1.2.3', dev: false },
          { ecosystem: 'npm', name: 'lodash', version: '4.17.20', dev: false },
        ],
      },
      findings: [
        {
          severity: 'high',
          title: 'Vulnerable dependency: lodash (Prototype Pollution CVE-2021-23337)',
          description: '"lodash@4.17.20" in package.json has a known high vulnerability.',
          remediation_hint: 'Upgrade lodash to >=4.17.21.',
        },
      ],
    },
  });

  assert.equal(sbom.bomFormat, 'CycloneDX');
  assert.equal(sbom.specVersion, '1.5');
  assert.match(sbom.serialNumber, /^urn:uuid:/);
  assert.equal(sbom.version, 1);
  assert.equal(sbom.components.length, 2);
  assert.equal(sbom.components[0].purl, 'pkg:npm/%40scope/auth-lib@1.2.3');
  assert.equal(sbom.components[1]['bom-ref'], 'npm:lodash@4.17.20');
  assert.equal(sbom.vulnerabilities.length, 1);
  assert.equal(sbom.vulnerabilities[0].id, 'CVE-2021-23337');
  assert.deepEqual(sbom.vulnerabilities[0].affects, [{ ref: 'npm:lodash@4.17.20' }]);
});

test('generateCycloneDxSbom emits empty components without inventing packages when inventory is absent', () => {
  const sbom = generateCycloneDxSbom({
    project_name: 'Live Only Target',
    report_json: { findings: [] },
  });

  assert.equal(sbom.bomFormat, 'CycloneDX');
  assert.equal(sbom.specVersion, '1.5');
  assert.deepEqual(sbom.components, []);
  assert.ok(
    sbom.metadata.properties.some(
      (p) => p.name === 'shipcheck:sbom:inventory-status' && /No dependency inventory/i.test(p.value)
    )
  );
});
