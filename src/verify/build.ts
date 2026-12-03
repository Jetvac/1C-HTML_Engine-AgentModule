// The verify processor (OnecHtmlVerify.epf): a form with one HTML document field whose module
// (probe/verify/Module.template.bsl) plays a job written by onec-html. Built once per platform and
// module version, then reused from a cache folder.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "../data.js";
import { assembleEpf, ensureInfobase, FORM_NS, ru, stringType, withCommon, XML_VERSION, type ProcessorSpec } from "../probe/build.js";

export const VERIFY_NAME = "OnecHtmlVerify";

const IDS: ProcessorSpec["ids"] = {
  processor: "1f0e5a7c-3b2d-4c1e-8a9f-6b5c4d3e2f10",
  objectId: "2a1f6b8d-4c3e-4d2f-9bae-7c6d5e4f3a21",
  typeId: "3b2a7c9e-5d4f-4e3a-8cbf-8d7e6f5a4b32",
  valueId: "4c3b8daf-6e5a-4f4b-9dc0-9e8f7a6b5c43",
  form: "5d4c9eb0-7f6b-4a5c-8ed1-af9a8b7c6d54",
};

function formXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Form ${FORM_NS} version="${XML_VERSION}">
	<Title>${ru("onec-html verify")}</Title>
	<AutoTitle>false</AutoTitle>
	<AutoCommandBar name="ФормаКоманднаяПанель" id="-1"/>
	<Events>
		<Event name="OnOpen">ПриОткрытии</Event>
	</Events>
	<ChildItems>
		<InputField name="Статус" id="4">
			<DataPath>Статус</DataPath>
			<TitleLocation>None</TitleLocation>
			<ReadOnly>true</ReadOnly>
			<ContextMenu name="СтатусКонтекстноеМеню" id="5"/>
			<ExtendedTooltip name="СтатусРасширеннаяПодсказка" id="6"/>
		</InputField>
		<HTMLDocumentField name="ПолеHTML" id="1">
			<DataPath>ПолеHTML</DataPath>
			<TitleLocation>None</TitleLocation>
			<Width>100</Width>
			<Height>30</Height>
			<ContextMenu name="ПолеHTMLКонтекстноеМеню" id="2"/>
			<ExtendedTooltip name="ПолеHTMLРасширеннаяПодсказка" id="3"/>
			<Events>
				<Event name="DocumentComplete">ПолеHTMLДокументСформирован</Event>
				<Event name="OnClick">ПолеHTMLПриНажатии</Event>
			</Events>
		</HTMLDocumentField>
	</ChildItems>
	<Attributes>
		<Attribute name="Объект" id="1">
			<Type><v8:Type>cfg:ExternalDataProcessorObject.${VERIFY_NAME}</v8:Type></Type>
			<MainAttribute>true</MainAttribute>
		</Attribute>
		<Attribute name="ПолеHTML" id="2">
			<Title>${ru("Поле HTML")}</Title>
			${stringType}
		</Attribute>
		<Attribute name="Статус" id="3">
			<Title>${ru("Статус")}</Title>
			${stringType}
		</Attribute>
	</Attributes>
</Form>
`;
}

export function verifyModule(): string {
  return withCommon(readFileSync(join(packageRoot, "probe", "verify", "Module.template.bsl"), "utf8"));
}

export function verifySpec(): ProcessorSpec {
  return { name: VERIFY_NAME, title: "onec-html verify", ids: IDS, formXml: formXml(), module: verifyModule() };
}

/** Where built processors and the scratch infobase live (kept between runs). */
export function cacheRoot(): string {
  const base = process.env.LOCALAPPDATA ?? (process.platform === "win32" ? tmpdir() : join(homedir(), ".cache"));
  return join(base, "onec-html", "verify");
}

/**
 * The processor for this platform and module version, built on first use (Designer takes ~10 s).
 * The scratch infobase is shared by all versions.
 */
export function ensureVerifyEpf(platform: string, options: { rebuild?: boolean } = {}): { epf: string; ib: string; built: boolean } {
  const spec = verifySpec();
  const hash = createHash("sha256").update(platform).update(spec.formXml).update(spec.module).digest("hex").slice(0, 12);
  const root = cacheRoot();
  const ib = join(root, "ib");
  const dir = join(root, `epf-${hash}`);
  const epf = join(dir, `${VERIFY_NAME}.epf`);
  ensureInfobase(platform, ib, root);
  if (existsSync(epf) && !options.rebuild) return { epf, ib, built: false };
  const built = assembleEpf(platform, spec, dir, ib);
  // Older builds (other platform or module versions) are not needed any more.
  for (const name of readdirSync(root)) if (/^epf-[0-9a-f]{12}$/.test(name) && join(root, name) !== dir) rmSync(join(root, name), { recursive: true, force: true });
  return { epf: built, ib, built: true };
}
