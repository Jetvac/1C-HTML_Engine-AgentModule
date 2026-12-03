// Builds the 1C probe: an external data processor (OnecHtmlProbe.epf) whose form hosts probe/page/probe.html.
// CLI: onec-html probe build [--out build/probe] [--platform "<path to 1cv8.exe or 1cv8t.exe>"] [--sources-only]
//
// Steps: embed the page into the form module, write the processor's XML sources, then (unless
// --sources-only) run Designer in batch mode to assemble the .epf, using a scratch file infobase.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot as root } from "../data.js";
const NAME = "OnecHtmlProbe";
const FORM = "Форма";
const XML_VERSION = "2.17";

/** An external data processor with one managed form ("Форма"). */
export interface ProcessorSpec {
  name: string;
  title: string;
  /** Fixed IDs so rebuilt sources are stable. */
  ids: { processor: string; objectId: string; typeId: string; valueId: string; form: string };
  formXml: string;
  module: string;
}

// Fixed IDs so rebuilt sources are stable.
const ID = {
  processor: "a3c2f0b8-4e1d-4f2a-9b7c-1d2e3f4a5b60",
  objectId: "b4d3e1c9-5f2e-4a3b-8c8d-2e3f4a5b6c71",
  typeId: "c5e4f2da-6a3f-4b4c-9d9e-3f4a5b6c7d82",
  valueId: "d6f5a3eb-7b4a-4c5d-8eaf-4a5b6c7d8e93",
  form: "e7a6b4fc-8c5b-4d6e-9fb0-5b6c7d8e9fa4",
};

export { XML_VERSION, FORM };

const NS =
  'xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:app="http://v8.1c.ru/8.2/managed-application/core" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" xmlns:cmi="http://v8.1c.ru/8.2/managed-application/cmi" xmlns:ent="http://v8.1c.ru/8.1/data/enterprise" xmlns:lf="http://v8.1c.ru/8.2/managed-application/logform" xmlns:style="http://v8.1c.ru/8.1/data/ui/style" xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web" xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows" xmlns:xen="http://v8.1c.ru/8.3/xcf/enums" xmlns:xpr="http://v8.1c.ru/8.3/xcf/predef" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';
export const FORM_NS =
  'xmlns="http://v8.1c.ru/8.3/xcf/logform" xmlns:app="http://v8.1c.ru/8.2/managed-application/core" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core" xmlns:dcssch="http://v8.1c.ru/8.1/data-composition-system/schema" xmlns:dcsset="http://v8.1c.ru/8.1/data-composition-system/settings" xmlns:ent="http://v8.1c.ru/8.1/data/enterprise" xmlns:lf="http://v8.1c.ru/8.2/managed-application/logform" xmlns:style="http://v8.1c.ru/8.1/data/ui/style" xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web" xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

export const ru = (text: string) => `<v8:item><v8:lang>ru</v8:lang><v8:content>${text}</v8:content></v8:item>`;
export const stringType = `<Type><v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>0</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers></Type>`;

function processorXml(spec: ProcessorSpec): string {
  const ID = spec.ids;
  const NAME = spec.name;
  return `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject ${NS} version="${XML_VERSION}">
	<ExternalDataProcessor uuid="${ID.processor}">
		<InternalInfo>
			<xr:ContainedObject>
				<xr:ClassId>c3831ec8-d8d5-4f93-8a22-f9bfae07327f</xr:ClassId>
				<xr:ObjectId>${ID.objectId}</xr:ObjectId>
			</xr:ContainedObject>
			<xr:GeneratedType name="ExternalDataProcessorObject.${NAME}" category="Object">
				<xr:TypeId>${ID.typeId}</xr:TypeId>
				<xr:ValueId>${ID.valueId}</xr:ValueId>
			</xr:GeneratedType>
		</InternalInfo>
		<Properties>
			<Name>${NAME}</Name>
			<Synonym>${ru(spec.title)}</Synonym>
			<Comment/>
			<DefaultForm>ExternalDataProcessor.${NAME}.Form.${FORM}</DefaultForm>
			<AuxiliaryForm/>
		</Properties>
		<ChildObjects>
			<Form>${FORM}</Form>
		</ChildObjects>
	</ExternalDataProcessor>
</MetaDataObject>
`;
}

function formMetaXml(spec: ProcessorSpec): string {
  const ID = spec.ids;
  return `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject ${NS} version="${XML_VERSION}">
	<Form uuid="${ID.form}">
		<Properties>
			<Name>${FORM}</Name>
			<Synonym>${ru(spec.title)}</Synonym>
			<Comment/>
			<FormType>Managed</FormType>
			<IncludeHelpInContents>false</IncludeHelpInContents>
			<UsePurposes>
				<v8:Value xsi:type="app:ApplicationUsePurpose">PlatformApplication</v8:Value>
				<v8:Value xsi:type="app:ApplicationUsePurpose">MobilePlatformApplication</v8:Value>
			</UsePurposes>
			<ExtendedPresentation/>
		</Properties>
	</Form>
</MetaDataObject>
`;
}

function formXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Form ${FORM_NS} version="${XML_VERSION}">
	<Title>${ru("onec-html probe")}</Title>
	<AutoTitle>false</AutoTitle>
	<AutoCommandBar name="ФормаКоманднаяПанель" id="-1">
		<ChildItems>
			<Button name="ФормаСобратьОтчет" id="10">
				<Type>CommandBarButton</Type>
				<CommandName>Form.Command.СобратьОтчет</CommandName>
				<ExtendedTooltip name="ФормаСобратьОтчетРасширеннаяПодсказка" id="11"/>
			</Button>
		</ChildItems>
	</AutoCommandBar>
	<Events>
		<Event name="OnOpen">ПриОткрытии</Event>
	</Events>
	<ChildItems>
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
		<InputField name="Отчет" id="4">
			<DataPath>Отчет</DataPath>
			<TitleLocation>None</TitleLocation>
			<MultiLine>true</MultiLine>
			<Height>6</Height>
			<ContextMenu name="ОтчетКонтекстноеМеню" id="5"/>
			<ExtendedTooltip name="ОтчетРасширеннаяПодсказка" id="6"/>
		</InputField>
	</ChildItems>
	<Attributes>
		<Attribute name="Объект" id="1">
			<Type><v8:Type>cfg:ExternalDataProcessorObject.${NAME}</v8:Type></Type>
			<MainAttribute>true</MainAttribute>
		</Attribute>
		<Attribute name="ПолеHTML" id="2">
			<Title>${ru("Поле HTML")}</Title>
			${stringType}
		</Attribute>
		<Attribute name="Отчет" id="3">
			<Title>${ru("Отчет")}</Title>
			${stringType}
		</Attribute>
	</Attributes>
	<Commands>
		<Command name="СобратьОтчет" id="1">
			<Title>${ru("Собрать отчет")}</Title>
			<Action>СобратьОтчет</Action>
		</Command>
	</Commands>
</Form>
`;
}

/** BSL string literal: quotes doubled, each continuation line starts with "|". */
export function bslStringLiteral(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  return lines.map((line, i) => (i === 0 ? '"' : "\t|") + line.replace(/"/g, '""')).join("\n") + '"';
}

export function buildModule(): string {
  const template = readFileSync(join(root, "probe", "1c", "Module.template.bsl"), "utf8");
  const page = readFileSync(join(root, "probe", "page", "probe.html"), "utf8");
  const fn = `&НаКлиенте
Функция ТекстСтраницыПробы()

	Возврат ${bslStringLiteral(page)};

КонецФункции
`;
  if (!template.includes("// @@PROBE_PAGE@@")) throw new Error("Module template lacks the // @@PROBE_PAGE@@ marker");
  return withCommon(template).replace("// @@PROBE_PAGE@@", fn);
}

/** Insert probe/1c/Common.bsl (helpers shared by the probe and verify modules) at // @@COMMON@@. */
export function withCommon(template: string): string {
  if (!template.includes("// @@COMMON@@")) throw new Error("Module template lacks the // @@COMMON@@ marker");
  const common = readFileSync(join(root, "probe", "1c", "Common.bsl"), "utf8");
  return template.replace("// @@COMMON@@", () => common);
}

function probeSpec(): ProcessorSpec {
  return { name: NAME, title: "onec-html probe", ids: ID, formXml: formXml(), module: buildModule() };
}

/** Write the probe's XML sources; returns the root XML file. */
export function writeSources(dir: string): string {
  return writeProcessorSources(dir, probeSpec());
}

/** Write a processor's XML sources; returns the root XML file. */
export function writeProcessorSources(dir: string, spec: ProcessorSpec): string {
  const NAME = spec.name;
  rmSync(dir, { recursive: true, force: true });
  const formDir = join(dir, NAME, "Forms", FORM, "Ext", "Form");
  mkdirSync(formDir, { recursive: true });
  const bom = "﻿";
  writeFileSync(join(dir, `${NAME}.xml`), bom + processorXml(spec));
  writeFileSync(join(dir, NAME, "Forms", `${FORM}.xml`), bom + formMetaXml(spec));
  writeFileSync(join(dir, NAME, "Forms", FORM, "Ext", "Form.xml"), bom + spec.formXml);
  writeFileSync(join(formDir, "Module.bsl"), bom + spec.module.replace(/\r?\n/g, "\r\n"));
  return join(dir, `${NAME}.xml`);
}

/** Newest 1cv8.exe / 1cv8t.exe under the usual install roots. */
export function findPlatform(): string | undefined {
  const roots = [process.env["ProgramFiles"], process.env["ProgramFiles(x86)"], process.env["LOCALAPPDATA"] && join(process.env["LOCALAPPDATA"], "Programs")]
    .filter((r): r is string => !!r)
    .flatMap((r) => ["1cv8", "1cv8t"].map((d) => join(r, d)));
  const found: { version: number[]; exe: string }[] = [];
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const v of readdirSync(r)) {
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(v)) continue;
      for (const exe of ["1cv8.exe", "1cv8t.exe"]) {
        const p = join(r, v, "bin", exe);
        if (existsSync(p)) found.push({ version: v.split(".").map(Number), exe: p });
      }
    }
  }
  found.sort((a, b) => {
    for (let i = 0; i < 4; i++) if (a.version[i] !== b.version[i]) return b.version[i]! - a.version[i]!;
    return 0;
  });
  return found[0]?.exe;
}

function designer(platform: string, args: string[], log: string): void {
  rmSync(log, { force: true });
  try {
    execFileSync(platform, [...args, "/Out", log, "/DisableStartupDialogs", "/DisableStartupMessages"], { stdio: "ignore", windowsHide: true });
  } catch {
    // Exit code is checked through the log below.
  }
  const text = existsSync(log) ? readFileSync(log, "utf8").replace(/^﻿/, "") : "";
  if (/ошибк|error|не удалось|failed/i.test(text) && !/успешно/i.test(text)) throw new Error(`Designer failed (${args[0]}):\n${text.trim()}`);
}

export function buildEpf(platform: string, outDir: string): string {
  return assembleEpf(platform, probeSpec(), outDir, join(outDir, "ib"));
}

/** Create the scratch file infobase if it doesn't exist. */
export function ensureInfobase(platform: string, ib: string, logDir: string): void {
  mkdirSync(logDir, { recursive: true });
  if (!existsSync(join(ib, "1Cv8.1CD"))) designer(platform, ["CREATEINFOBASE", `File=${ib}`], join(logDir, "create.log"));
}

/** Write the sources and assemble <outDir>/<name>.epf with Designer in batch mode. */
export function assembleEpf(platform: string, spec: ProcessorSpec, outDir: string, ib: string): string {
  mkdirSync(outDir, { recursive: true });
  const src = writeProcessorSources(join(outDir, "src"), spec);
  ensureInfobase(platform, ib, outDir);
  const epf = join(outDir, `${spec.name}.epf`);
  rmSync(epf, { force: true });
  designer(platform, ["DESIGNER", "/F", ib, "/LoadExternalDataProcessorOrReportFromFiles", src, epf], join(outDir, "build.log"));
  if (!existsSync(epf)) throw new Error(`Designer did not produce ${epf}. Log:\n${readFileSync(join(outDir, "build.log"), "utf8")}`);
  return epf;
}

/** Thin client next to the given 1cv8(t).exe: 1cv8c.exe, or 1cv8ct.exe for the training edition. */
export function thinClientFor(platform: string): string {
  const dir = join(platform, "..");
  for (const exe of ["1cv8c.exe", "1cv8ct.exe"]) if (existsSync(join(dir, exe))) return join(dir, exe);
  return platform;
}

/**
 * Run the probe in the thin client. auto: collects without manual steps and exits (waits up to timeoutMs).
 * manual: opens the form and returns at once; the report is written to `report` when you press Собрать отчет.
 */
export function runProbe(platform: string, outDir: string, options: { auto: boolean; report: string; timeoutMs?: number }): void {
  const epf = join(outDir, `${NAME}.epf`);
  const ib = join(outDir, "ib");
  if (!existsSync(epf)) throw new Error(`${epf} not found; run "onec-html probe build" first`);
  rmSync(options.report, { force: true });
  const args = ["/F", ib, "/Execute", epf, "/C", `${options.auto ? "onecprobe-auto" : "onecprobe-report"}=${options.report}`, "/DisableStartupDialogs", "/DisableStartupMessages"];
  if (options.auto) {
    try {
      execFileSync(thinClientFor(platform), args, { stdio: "ignore", timeout: options.timeoutMs ?? 120_000 });
    } catch (e) {
      if (!existsSync(options.report)) throw new Error(`The probe did not write a report (${(e as Error).message}). Run it with --manual to see 1C error messages.`);
    }
    if (!existsSync(options.report)) throw new Error("The probe exited without writing a report. Run it with --manual to see 1C error messages.");
  } else {
    spawn(thinClientFor(platform), args, { detached: true, stdio: "ignore" }).unref();
  }
}
