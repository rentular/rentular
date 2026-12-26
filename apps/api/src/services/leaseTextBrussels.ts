/**
 * The wording of a Brussels residential lease, in four languages.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * It holds Brussels wording only, drafted against the Code bruxellois du
 * Logement, Title XI, as amended by the ordonnance of 4 April 2024 (arts. 218,
 * 218/1, 220, 220/1 and 237 to 239). The Flemish and Walloon modules are two
 * other statutes and no paragraph is shared with either.
 *
 * The wording is a draft. The owner approves it per language before any
 * generated lease reaches a real tenant.
 *
 * Two things turn on the signing date, because several provisions of the
 * ordonnance apply only to leases concluded or renewed from 1 November 2024:
 * the deposit forms and ceiling, and whether tenant insurance is the statutory
 * default. The text says which regime applies rather than stating one of them
 * as if it were timeless.
 *
 * CBL art. 218 par. 5 requires the official explanatory annex to accompany the
 * lease. Rentular does not hold that government document, so the text names
 * the requirement, says the annex is not part of this electronic document, and
 * says the landlord hands it over. It never claims the annex is attached or
 * forms part of the lease.
 */

import {
  formatEur,
  formatLongDate,
  type LetterLanguage,
} from "../lib/belgianFormat";
import { BRUSSELS_NEW_REGIME_FROM } from "./leaseClauses";
import type { LeaseDocumentParams, LeaseParty } from "./leaseDocumentTypes";
import type {
  LeaseArticle,
  RegionLeaseContent,
  RegionLeaseText,
} from "./leaseText";

type ResidentialType =
  | "residential_short"
  | "residential_long"
  | "residential_lifetime";

type MetersKind = "individual" | "collective" | "mixed";

interface BrusselsCopy {
  title: string;
  optionalClausesHeading: string;
  signatureIntro: string;
  roleLabels: { landlord: string; tenant: string };
  titles: {
    parties: string;
    premises: string;
    duration: string;
    rent: string;
    charges: string;
    meters: string;
    deposit: string;
    insurance: string;
    inventory: string;
    termination: string;
    registration: string;
    annex: string;
  };
  landlordHeading: string;
  tenantHeading: string;
  domicile(value: string): string;
  registeredOffice(value: string): string;
  enterprise(value: string): string;
  register(value: string): string;
  birth(date: string, place: string): string;
  partiesClosing: string;
  premisesLines(address: string, description: string): string[];
  natureLine: Record<ResidentialType, string>;
  startLine(date: string): string;
  endLine(date: string): string;
  rentLines(rent: string, reference: string, day: string): string[];
  chargesNone: string;
  chargesList(breakdown: string, amount: string): string;
  basisFixed: string;
  basisProvision: string;
  allocationItem(value: string): string;
  quotitiesItem(value: string): string;
  quotitiesNone: string;
  meterLine: Record<MetersKind, string>;
  meterCodes(value: string): string;
  depositLines(
    amount: string,
    newRegime: boolean,
    account: string | null,
  ): string[];
  insuranceLine(newRegime: boolean): string;
  inventoryLines: string[];
  terminationLines: Record<ResidentialType, string[]>;
  registrationLines: string[];
  annexLines: string[];
}

const BRUSSELS_COPY: Record<LetterLanguage, BrusselsCopy> = {
  nl: {
    title: "Woninghuurovereenkomst naar Brussels recht",
    optionalClausesHeading: "Bijzondere bedingen",
    signatureIntro:
      "De partijen bevestigen de inhoud van deze overeenkomst en plaatsen hun elektronische handtekening.",
    roleLabels: { landlord: "De verhuurder", tenant: "De huurder" },
    titles: {
      parties: "De partijen",
      premises: "Het verhuurde goed",
      duration: "Duur van de huurovereenkomst",
      rent: "Huurprijs en referentiehuurprijs",
      charges: "Kosten en lasten",
      meters: "Individuele meters",
      deposit: "Huurwaarborg",
      insurance: "Verzekering van de huurder",
      inventory: "Plaatsbeschrijving",
      termination: "Opzegging",
      registration: "Registratie",
      annex: "Toelichtende bijlage",
    },
    landlordHeading: "De verhuurder is:",
    tenantHeading: "De huurder is:",
    domicile: (value) => `woonachtig te ${value}`,
    registeredOffice: (value) =>
      `met maatschappelijke zetel gevestigd te ${value}`,
    enterprise: (value) => `ingeschreven onder ondernemingsnummer ${value}`,
    register: (value) => `rijksregisternummer ${value}`,
    birth: (date, place) => `geboorteplaats en geboortedatum: ${place}, ${date}`,
    partiesClosing:
      "De partijen sluiten deze overeenkomst onder titel XI van de Brusselse Huisvestingscode, zoals gewijzigd door de ordonnantie van 4 april 2024.",
    premisesLines: (address, description) => [
      `Het verhuurde goed is gelegen te ${address}.`,
      `Het goed dat wordt verhuurd, bestaat uit ${description}.`,
      "De huurder vestigt er zijn hoofdverblijfplaats.",
    ],
    natureLine: {
      residential_long:
        "De huurovereenkomst wordt gesloten voor negen jaar. Artikel 237, par. 1 van de Brusselse Huisvestingscode zet een duur tussen drie en negen jaar om in negen jaar.",
      residential_short:
        "De huurovereenkomst wordt gesloten voor ten hoogste drie jaar en is binnen die drie jaar eenmaal verlengbaar (artikel 238 van de Brusselse Huisvestingscode).",
      residential_lifetime:
        "De huurovereenkomst wordt gesloten voor het leven van de huurder (artikel 239, par. 2 van de Brusselse Huisvestingscode).",
    },
    startLine: (date) => `De huurovereenkomst vangt aan op ${date}.`,
    endLine: (date) => `Zij neemt een einde op ${date}.`,
    rentLines: (rent, reference, day) => [
      `De huurprijs bedraagt ${rent} per maand, zonder de privatieve en de gemeenschappelijke kosten.`,
      `De referentiehuurprijs voor een vergelijkbaar goed, zoals gepubliceerd op loyers.brussels, bedraagt ${reference}.`,
      `De huurder maakt de huurprijs over tegen dag ${day} van de maand waarop hij slaat.`,
    ],
    chargesNone:
      "Er worden geen kosten of lasten naast de huurprijs aangerekend.",
    chargesList: (breakdown, amount) =>
      `Lijst en bedrag van de kosten: ${breakdown}, samen ${amount} per maand.`,
    basisFixed:
      "Berekeningsbasis: de kosten worden aangerekend als een vast forfait, dat niet tegen de werkelijke kosten wordt afgerekend.",
    basisProvision:
      "Berekeningsbasis: de kosten worden aangerekend als voorschotten op de werkelijke kosten, die worden afgerekend op voorlegging van de bewijsstukken.",
    allocationItem: (value) =>
      `Berekeningswijze van de voorschotten: ${value}.`,
    quotitiesItem: (value) =>
      `Het verhuurde goed vertegenwoordigt ${value} aandelen in de mede-eigendom.`,
    quotitiesNone:
      "Het verhuurde goed maakt geen deel uit van een mede-eigendom.",
    meterLine: {
      individual:
        "Voor water, gas en elektriciteit beschikt het goed over individuele meters.",
      collective:
        "Voor water, gas en elektriciteit beschikt het goed niet over individuele meters.",
      mixed:
        "Voor een deel van water, gas en elektriciteit beschikt het goed over individuele meters.",
    },
    meterCodes: (value) => `Meternummers en EAN-codes: ${value}.`,
    depositLines: (amount, newRegime, account) => [
      `De huurwaarborg beloopt ${amount}.`,
      newRegime
        ? "Voor een huurovereenkomst die vanaf 1 november 2024 wordt gesloten of hernieuwd, beperkt de Brusselse Huisvestingscode de waarborg tot twee maanden huur, in een van de vijf vormen die hij opsomt. Alleen de progressieve bankwaarborg behoudt een plafond van drie maanden."
        : "Voor een huurovereenkomst die voor 1 november 2024 is gesloten, geldt het vorige stelsel, waarin de waarborg voor sommige vormen drie maanden huur bedraagt.",
      account === null
        ? "De partijen duiden de vorm van de waarborg aan binnen die opsomming."
        : `De waarborg staat op rekening ${account}.`,
    ],
    insuranceLine: (newRegime) =>
      newRegime
        ? "Sinds 1 november 2024 maakt artikel 220/1 van de Brusselse Huisvestingscode de verzekering van de huurder tegen brand en waterschade tot het wettelijke stelsel bij ontstentenis van een andersluidend beding. De partijen kunnen daarvan afwijken."
        : "Voor een huurovereenkomst van voor 1 november 2024 is de verzekering van de huurder geen wettelijk stelsel bij ontstentenis van beding; zij geldt alleen wanneer de partijen haar overeenkomen.",
    inventoryLines: [
      "De partijen stellen bij de intrede een plaatsbeschrijving op. Een beding dat zegt dat het goed in goede staat is en de partijen bekend, geldt niet als plaatsbeschrijving (artikel 220 van de Brusselse Huisvestingscode).",
      "De partijen kunnen samen één gespecialiseerde derde aanstellen; de erelonen van die deskundige worden tussen hen gedeeld. Een partij die haar eigen deskundige meebrengt, draagt die kosten alleen.",
      "Een plaatsbeschrijving die door één partij of door haar eigen deskundige is opgesteld, kan door de andere partij altijd worden betwist.",
      "Bestaan er individuele meters, dan dragen de intredende en de uittredende plaatsbeschrijving de meterstanden, de meternummers en de EAN-codes.",
      "Elke partij kan een uittredende plaatsbeschrijving op tegenspraak vragen, op gedeelde kosten, op te stellen nadat de huurder het goed heeft verlaten en voor de teruggave van de sleutels, en uiterlijk binnen de maand na het verlaten.",
    ],
    terminationLines: {
      residential_long: [
        "De huurder kan de overeenkomst op elk ogenblik opzeggen met drie maanden opzegging. In de eerste drie jaar is een vergoeding van drie, twee of één maand huur verschuldigd, daarna niet meer (artikel 237, par. 5).",
        "De verhuurder kan opzeggen voor eigen bewoning op elk ogenblik met zes maanden opzegging (artikel 237, par. 2), voor werken bij het einde van een driejarige periode (par. 3), en zonder motief bij het einde van de eerste of de tweede driejarige periode met zes maanden opzegging en negen of zes maanden vergoeding (par. 4).",
        "Deze overeenkomst kan elk van die mogelijkheden uitsluiten of beperken.",
      ],
      residential_short: [
        "De huurder kan de overeenkomst op elk ogenblik opzeggen met drie maanden opzegging en een vergoeding van één maand huur. Een overeenkomst van minder dan zes maanden kan niet vroegtijdig worden opgezegd.",
        "De verhuurder kan pas na het eerste jaar opzeggen, en alleen voor persoonlijke bewoning of die van een familielid, met drie maanden opzegging en een vergoeding van één maand huur. De opzegging voor werken en de opzegging zonder motief gelden niet voor een overeenkomst van korte duur (artikel 238).",
      ],
      residential_lifetime: [
        "De huurovereenkomst dooft uit bij het overlijden van de huurder.",
        "De huurder kan opzeggen zoals bij een overeenkomst van negen jaar, met drie maanden opzegging.",
        "De opzegging voor persoonlijke bewoning, de opzegging voor werken en de opzegging zonder motief zijn uitgesloten, tenzij de partijen anders beslissen (artikel 239, par. 2).",
      ],
    },
    registrationLines: [
      "De registratie van deze overeenkomst is de verplichting van de verhuurder en gebeurt binnen twee maanden na de ondertekening.",
      "Sinds het arrest van het Grondwettelijk Hof van 3 april 2025 gebeurt de registratie van een Brusselse huurovereenkomst zowel federaal via MyRent als gewestelijk via IRISrent. De ene registratie vervangt de andere niet.",
      "Een Brusselse huurovereenkomst die niet is geregistreerd, kan niet worden geïndexeerd.",
    ],
    annexLines: [
      "Artikel 218, par. 5 van de Brusselse Huisvestingscode vereist dat de officiële toelichtende bijlage de huurovereenkomst vergezelt.",
      "Die toelichtende bijlage is een document van het Brussels Hoofdstedelijk Gewest. Zij is niet in dit elektronische document opgenomen. De verhuurder bezorgt haar afzonderlijk aan de huurder.",
    ],
  },

  fr: {
    title: "Bail d'habitation de droit bruxellois",
    optionalClausesHeading: "Clauses spéciales",
    signatureIntro:
      "Les parties confirment le contenu du présent bail et y apposent leur signature électronique.",
    roleLabels: { landlord: "Le bailleur", tenant: "Le preneur" },
    titles: {
      parties: "Les parties",
      premises: "Le bien loué",
      duration: "Durée du bail",
      rent: "Loyer et loyer de référence",
      charges: "Frais et charges",
      meters: "Compteurs individuels",
      deposit: "Garantie locative",
      insurance: "Assurance du preneur",
      inventory: "État des lieux",
      termination: "Congé",
      registration: "Enregistrement",
      annex: "Annexe explicative",
    },
    landlordHeading: "Le bailleur est :",
    tenantHeading: "Le preneur est :",
    domicile: (value) => `résidant à ${value}`,
    registeredOffice: (value) => `dont le siège social est établi à ${value}`,
    enterprise: (value) => `inscrit sous le numéro d'entreprise ${value}`,
    register: (value) => `registre national ${value}`,
    birth: (date, place) => `lieu et date de naissance : ${place}, ${date}`,
    partiesClosing:
      "Les parties concluent le présent bail sous le titre XI du Code bruxellois du Logement, tel que modifié par l'ordonnance du 4 avril 2024.",
    premisesLines: (address, description) => [
      `Le bien loué est situé ${address}.`,
      `Le bien donné en location se compose de ${description}.`,
      "Le preneur y établit sa résidence principale.",
    ],
    natureLine: {
      residential_long:
        "Le bail est conclu pour neuf ans. L'article 237, par. 1 du Code bruxellois du Logement convertit en neuf ans une durée comprise entre trois et neuf ans.",
      residential_short:
        "Le bail est conclu pour trois ans au plus et est prorogeable une fois dans la limite de ces trois ans (article 238 du Code bruxellois du Logement).",
      residential_lifetime:
        "Le bail est conclu pour la vie du preneur (article 239, par. 2 du Code bruxellois du Logement).",
    },
    startLine: (date) => `Le bail débute le ${date}.`,
    endLine: (date) => `Il se clôture le ${date}.`,
    rentLines: (rent, reference, day) => [
      `Le loyer s'élève à ${rent} par mois, hors charges privatives et communes.`,
      `Le loyer de référence pour un bien comparable, tel que publié sur loyers.brussels, s'élève à ${reference}.`,
      `Le preneur verse le loyer pour le jour ${day} du mois auquel il correspond.`,
    ],
    chargesNone: "Aucun frais et aucune charge ne sont imputés en plus du loyer.",
    chargesList: (breakdown, amount) =>
      `Liste et montant des charges : ${breakdown}, soit ${amount} par mois.`,
    basisFixed:
      "Base de calcul : les charges sont imputées sous la forme d'un forfait fixe, qui ne fait l'objet d'aucun décompte par rapport aux frais réels.",
    basisProvision:
      "Base de calcul : les charges sont imputées sous la forme de provisions sur les frais réels, lesquelles font l'objet d'un décompte sur présentation des pièces justificatives.",
    allocationItem: (value) =>
      `Mode de calcul des provisions : ${value}.`,
    quotitiesItem: (value) =>
      `Le bien loué représente ${value} quotités dans la copropriété.`,
    quotitiesNone: "Le bien loué ne fait pas partie d'une copropriété.",
    meterLine: {
      individual:
        "Pour l'eau, le gaz et l'électricité, le bien dispose de compteurs individuels.",
      collective:
        "Pour l'eau, le gaz et l'électricité, le bien ne dispose pas de compteurs individuels.",
      mixed:
        "Pour une partie de l'eau, du gaz et de l'électricité, le bien dispose de compteurs individuels.",
    },
    meterCodes: (value) => `Numéros de compteur et codes EAN : ${value}.`,
    depositLines: (amount, newRegime, account) => [
      `La garantie locative se monte à ${amount}.`,
      newRegime
        ? "Pour un bail conclu ou renouvelé à partir du 1er novembre 2024, le Code bruxellois du Logement limite la garantie à deux mois de loyer, sous une des cinq formes qu'il énumère. Seule la garantie bancaire progressive conserve un plafond de trois mois."
        : "Pour un bail conclu avant le 1er novembre 2024, l'ancien régime s'applique, sous lequel la garantie atteint trois mois de loyer pour certaines formes.",
      account === null
        ? "Les parties désignent la forme de la garantie au sein de cette énumération."
        : `La garantie se trouve sur le compte ${account}.`,
    ],
    insuranceLine: (newRegime) =>
      newRegime
        ? "Depuis le 1er novembre 2024, l'article 220/1 du Code bruxellois du Logement fait de l'assurance du preneur contre l'incendie et les dégâts des eaux le régime légal à défaut de clause contraire. Les parties peuvent y déroger."
        : "Pour un bail antérieur au 1er novembre 2024, l'assurance du preneur n'est pas le régime légal à défaut de clause ; elle ne s'applique que si les parties en conviennent.",
    inventoryLines: [
      "Les parties établissent un état des lieux à l'entrée. Une clause énonçant que le bien est en bon état et bien connu des parties ne vaut pas état des lieux (article 220 du Code bruxellois du Logement).",
      "Les parties peuvent désigner ensemble un seul tiers spécialisé ; les honoraires de cet expert sont partagés entre elles. La partie qui amène son propre expert en supporte seule les frais.",
      "Un état des lieux établi par une seule partie ou par son propre expert peut toujours être contesté par l'autre partie.",
      "Lorsque des compteurs individuels existent, les états des lieux d'entrée et de sortie portent les relevés, les numéros de compteur et les codes EAN.",
      "Chaque partie peut exiger un état des lieux de sortie contradictoire, à frais partagés, établi après la libération des lieux par le preneur et avant la remise des clés, et au plus tard dans le mois de la libération des lieux.",
    ],
    terminationLines: {
      residential_long: [
        "Le preneur peut donner congé à tout moment moyennant trois mois. Au cours des trois premières années, une indemnité de trois, deux ou un mois de loyer est due, plus rien ensuite (article 237, par. 5).",
        "Le bailleur peut donner congé pour occupation personnelle à tout moment moyennant six mois (article 237, par. 2), pour travaux à la fin d'un triennat (par. 3), et sans motif à la fin du premier ou du deuxième triennat moyennant six mois de congé et neuf ou six mois d'indemnité (par. 4).",
        "Le présent bail peut exclure ou limiter chacune de ces possibilités.",
      ],
      residential_short: [
        "Le preneur peut donner congé à tout moment moyennant trois mois et une indemnité d'un mois de loyer. Un bail de moins de six mois ne peut pas être résilié de manière anticipée.",
        "Le bailleur ne peut donner congé qu'après la première année, et uniquement pour occupation personnelle ou par un membre de la famille, moyennant trois mois de congé et une indemnité d'un mois de loyer. Le congé pour travaux et le congé sans motif ne s'appliquent pas à un bail de courte durée (article 238).",
      ],
      residential_lifetime: [
        "Le bail s'éteint au décès du preneur.",
        "Le preneur peut donner congé comme pour un bail de neuf ans, moyennant trois mois.",
        "Le congé pour occupation personnelle, le congé pour travaux et le congé sans motif sont exclus, sauf si les parties en décident autrement (article 239, par. 2).",
      ],
    },
    registrationLines: [
      "L'enregistrement du présent bail est l'obligation du bailleur et intervient dans les deux mois de la signature.",
      "Depuis l'arrêt de la Cour constitutionnelle du 3 avril 2025, l'enregistrement d'un bail bruxellois se fait tant au niveau fédéral par MyRent qu'au niveau régional par IRISrent. L'un ne remplace pas l'autre.",
      "Un bail bruxellois qui n'est pas enregistré ne peut pas être indexé.",
    ],
    annexLines: [
      "L'article 218, par. 5 du Code bruxellois du Logement exige que l'annexe explicative officielle accompagne le bail.",
      "Cette annexe explicative est un document de la Région de Bruxelles-Capitale. Elle n'est pas reprise dans le présent document électronique. Le bailleur la transmet au preneur séparément.",
    ],
  },

  de: {
    title: "Wohnungsmietvertrag nach Brüsseler Recht",
    optionalClausesHeading: "Besondere Klauseln",
    signatureIntro:
      "Die Parteien bestätigen den Inhalt dieses Vertrags und setzen ihre elektronische Signatur darunter.",
    roleLabels: { landlord: "Der Vermieter", tenant: "Der Mieter" },
    titles: {
      parties: "Die Parteien",
      premises: "Die vermietete Immobilie",
      duration: "Dauer des Mietvertrags",
      rent: "Miete und Referenzmiete",
      charges: "Kosten und Lasten",
      meters: "Eigene Zähler",
      deposit: "Mietkaution",
      insurance: "Versicherung des Mieters",
      inventory: "Wohnungsbeschreibung",
      termination: "Kündigung",
      registration: "Registrierung",
      annex: "Erläuternde Anlage",
    },
    landlordHeading: "Vermieter ist:",
    tenantHeading: "Mieter ist:",
    domicile: (value) => `ansässig in ${value}`,
    registeredOffice: (value) =>
      `deren Gesellschaftssitz sich in ${value} befindet`,
    enterprise: (value) => `eingetragen unter der Unternehmensnummer ${value}`,
    register: (value) => `Nationalregister ${value}`,
    birth: (date, place) => `Geburtsort und Geburtsdatum: ${place}, ${date}`,
    partiesClosing:
      "Die Parteien schließen diesen Vertrag unter Titel XI des Brüsseler Wohngesetzbuchs, in der durch die Ordonnanz vom 4. April 2024 geänderten Fassung.",
    premisesLines: (address, description) => [
      `Die vermietete Immobilie befindet sich in ${address}.`,
      `Die vermietete Sache besteht aus ${description}.`,
      "Der Mieter begründet dort seinen Hauptwohnsitz.",
    ],
    natureLine: {
      residential_long:
        "Der Mietvertrag wird über neun Jahre geschlossen. Artikel 237, Par. 1 des Brüsseler Wohngesetzbuchs wandelt eine Dauer zwischen drei und neun Jahren in neun Jahre um.",
      residential_short:
        "Der Mietvertrag wird über höchstens drei Jahre geschlossen und ist innerhalb dieser drei Jahre einmal verlängerbar (Artikel 238 des Brüsseler Wohngesetzbuchs).",
      residential_lifetime:
        "Der Mietvertrag wird auf Lebenszeit des Mieters geschlossen (Artikel 239, Par. 2 des Brüsseler Wohngesetzbuchs).",
    },
    startLine: (date) => `Der Mietvertrag beginnt am ${date}.`,
    endLine: (date) => `Er schließt am ${date} ab.`,
    rentLines: (rent, reference, day) => [
      `Die Miete beträgt ${rent} pro Monat, ohne private und gemeinsame Kosten.`,
      `Die Referenzmiete für eine vergleichbare Immobilie, wie auf loyers.brussels veröffentlicht, beträgt ${reference}.`,
      `Der Mieter überweist die Miete zum Tag ${day} des Monats, auf den sie entfällt.`,
    ],
    chargesNone:
      "Neben der Miete werden keine Kosten und keine Lasten angerechnet.",
    chargesList: (breakdown, amount) =>
      `Liste und Betrag der Kosten: ${breakdown}, zusammen ${amount} pro Monat.`,
    basisFixed:
      "Berechnungsgrundlage: die Kosten werden als feste Pauschale angerechnet, die nicht gegen die tatsächlichen Kosten abgerechnet wird.",
    basisProvision:
      "Berechnungsgrundlage: die Kosten werden als Vorschüsse auf die tatsächlichen Kosten angerechnet, die unter Vorlage der Belege abgerechnet werden.",
    allocationItem: (value) => `Berechnungsweise der Vorschüsse: ${value}.`,
    quotitiesItem: (value) =>
      `Die vermietete Immobilie steht für ${value} Anteile an der Miteigentümergemeinschaft.`,
    quotitiesNone:
      "Die vermietete Immobilie gehört zu keiner Miteigentümergemeinschaft.",
    meterLine: {
      individual:
        "Für Wasser, Gas und Strom verfügt die Immobilie über eigene Zähler.",
      collective:
        "Für Wasser, Gas und Strom verfügt die Immobilie über keine eigenen Zähler.",
      mixed:
        "Für einen Teil von Wasser, Gas und Strom verfügt die Immobilie über eigene Zähler.",
    },
    meterCodes: (value) => `Zählernummern und EAN-Codes: ${value}.`,
    depositLines: (amount, newRegime, account) => [
      `Die Mietkaution macht ${amount} aus.`,
      newRegime
        ? "Für einen Mietvertrag, der ab dem 1. November 2024 geschlossen oder erneuert wird, begrenzt das Brüsseler Wohngesetzbuch die Kaution auf zwei Monatsmieten, in einer der fünf dort aufgezählten Formen. Allein die gestaffelte Bankgarantie behält eine Obergrenze von drei Monaten."
        : "Für einen vor dem 1. November 2024 geschlossenen Mietvertrag gilt das frühere Regime, unter dem die Kaution für bestimmte Formen drei Monatsmieten beträgt.",
      account === null
        ? "Die Parteien bestimmen die Form der Kaution innerhalb dieser Aufzählung."
        : `Die Kaution befindet sich auf dem Konto ${account}.`,
    ],
    insuranceLine: (newRegime) =>
      newRegime
        ? "Seit dem 1. November 2024 macht Artikel 220/1 des Brüsseler Wohngesetzbuchs die Versicherung des Mieters gegen Brand und Wasserschäden mangels abweichender Klausel zum gesetzlichen Regime. Die Parteien können davon abweichen."
        : "Für einen Mietvertrag von vor dem 1. November 2024 ist die Versicherung des Mieters mangels Klausel kein gesetzliches Regime; sie gilt nur, wenn die Parteien sie vereinbaren.",
    inventoryLines: [
      "Die Parteien erstellen beim Einzug eine Wohnungsbeschreibung. Eine Klausel, nach der die Immobilie in gutem Zustand und den Parteien wohlbekannt ist, gilt nicht als Wohnungsbeschreibung (Artikel 220 des Brüsseler Wohngesetzbuchs).",
      "Die Parteien können gemeinsam einen einzigen spezialisierten Dritten bestellen; die Honorare dieses Sachverständigen werden zwischen ihnen geteilt. Die Partei, die ihren eigenen Sachverständigen mitbringt, trägt dessen Kosten allein.",
      "Eine von einer Partei oder von ihrem eigenen Sachverständigen erstellte Wohnungsbeschreibung kann von der anderen Partei jederzeit angefochten werden.",
      "Bestehen eigene Zähler, so tragen die Wohnungsbeschreibungen beim Einzug und beim Auszug die Zählerstände, die Zählernummern und die EAN-Codes.",
      "Jede Partei kann eine im Widerspruchsverfahren aufgenommene Wohnungsbeschreibung beim Auszug verlangen, zu geteilten Kosten, zu erstellen nachdem der Mieter die Räume geräumt hat und vor der Rückgabe der Schlüssel, spätestens binnen eines Monats nach der Räumung.",
    ],
    terminationLines: {
      residential_long: [
        "Der Mieter kann jederzeit mit drei Monaten kündigen. In den ersten drei Jahren ist eine Entschädigung von drei, zwei oder einer Monatsmiete geschuldet, danach keine mehr (Artikel 237, Par. 5).",
        "Der Vermieter kann zur Eigennutzung jederzeit mit sechs Monaten kündigen (Artikel 237, Par. 2), für Arbeiten zum Ende eines Dreijahreszeitraums (Par. 3) und ohne Begründung zum Ende des ersten oder des zweiten Dreijahreszeitraums mit sechs Monaten Kündigungsfrist und neun oder sechs Monatsmieten Entschädigung (Par. 4).",
        "Dieser Vertrag kann jede dieser Möglichkeiten ausschließen oder begrenzen.",
      ],
      residential_short: [
        "Der Mieter kann jederzeit mit drei Monaten und einer Entschädigung von einer Monatsmiete kündigen. Ein Vertrag von weniger als sechs Monaten kann nicht vorzeitig gekündigt werden.",
        "Der Vermieter kann erst nach dem ersten Jahr kündigen, und nur zur persönlichen Nutzung oder zur Nutzung durch ein Familienmitglied, mit drei Monaten Kündigungsfrist und einer Entschädigung von einer Monatsmiete. Die Kündigung für Arbeiten und die Kündigung ohne Begründung gelten für einen Vertrag von kurzer Dauer nicht (Artikel 238).",
      ],
      residential_lifetime: [
        "Der Vertrag erlischt mit dem Tod des Mieters.",
        "Der Mieter kann wie bei einem Vertrag über neun Jahre mit drei Monaten kündigen.",
        "Die Kündigung zur persönlichen Nutzung, die Kündigung für Arbeiten und die Kündigung ohne Begründung sind ausgeschlossen, sofern die Parteien nichts anderes beschließen (Artikel 239, Par. 2).",
      ],
    },
    registrationLines: [
      "Die Registrierung dieses Vertrags ist Pflicht des Vermieters und erfolgt binnen zwei Monaten nach der Unterzeichnung.",
      "Seit dem Entscheid des Verfassungsgerichtshofs vom 3. April 2025 erfolgt die Registrierung eines Brüsseler Mietvertrags sowohl föderal über MyRent als auch regional über IRISrent. Die eine ersetzt die andere nicht.",
      "Ein Brüsseler Mietvertrag, der nicht registriert ist, kann nicht indexiert werden.",
    ],
    annexLines: [
      "Artikel 218, Par. 5 des Brüsseler Wohngesetzbuchs verlangt, dass die amtliche erläuternde Anlage den Mietvertrag begleitet.",
      "Diese erläuternde Anlage ist ein Dokument der Region Brüssel-Hauptstadt. Sie ist in diesem elektronischen Dokument nicht enthalten. Der Vermieter lässt sie dem Mieter gesondert zukommen.",
    ],
  },

  en: {
    title: "Residential lease under Brussels law",
    optionalClausesHeading: "Special clauses",
    signatureIntro:
      "The parties confirm the content of this lease and put their electronic signature to it.",
    roleLabels: { landlord: "The landlord", tenant: "The tenant" },
    titles: {
      parties: "The parties",
      premises: "The let property",
      duration: "Duration of the lease",
      rent: "Rent and reference rent",
      charges: "Costs and charges",
      meters: "Individual meters",
      deposit: "Rental deposit",
      insurance: "The tenant's insurance",
      inventory: "Inventory of fixtures",
      termination: "Notice",
      registration: "Registration",
      annex: "Explanatory annex",
    },
    landlordHeading: "The landlord is:",
    tenantHeading: "The tenant is:",
    domicile: (value) => `residing at ${value}`,
    registeredOffice: (value) =>
      `whose registered office is established at ${value}`,
    enterprise: (value) => `registered under enterprise number ${value}`,
    register: (value) => `national register ${value}`,
    birth: (date, place) => `place and date of birth: ${place}, ${date}`,
    partiesClosing:
      "The parties conclude this lease under Title XI of the Brussels Housing Code, as amended by the ordinance of 4 April 2024.",
    premisesLines: (address, description) => [
      `The let property is situated at ${address}.`,
      `The property let consists of ${description}.`,
      "The tenant establishes their main residence there.",
    ],
    natureLine: {
      residential_long:
        "The lease is concluded for nine years. Article 237, par. 1 of the Brussels Housing Code converts a term of between three and nine years into nine years.",
      residential_short:
        "The lease is concluded for three years at most and may be extended once within those three years (article 238 of the Brussels Housing Code).",
      residential_lifetime:
        "The lease is concluded for the tenant's lifetime (article 239, par. 2 of the Brussels Housing Code).",
    },
    startLine: (date) => `The lease begins on ${date}.`,
    endLine: (date) => `It closes on ${date}.`,
    rentLines: (rent, reference, day) => [
      `The rent is ${rent} per month, excluding private and common charges.`,
      `The reference rent for a comparable property, as published on loyers.brussels, is ${reference}.`,
      `The tenant transfers the rent by day ${day} of the month it corresponds to.`,
    ],
    chargesNone: "No costs and no charges are charged on top of the rent.",
    chargesList: (breakdown, amount) =>
      `List and amount of the charges: ${breakdown}, ${amount} per month in total.`,
    basisFixed:
      "Calculation basis: the charges are charged as a fixed lump sum, which is not settled against the actual costs.",
    basisProvision:
      "Calculation basis: the charges are charged as advance payments towards the actual costs, settled on production of the supporting documents.",
    allocationItem: (value) =>
      `Method of calculating the advance payments: ${value}.`,
    quotitiesItem: (value) =>
      `The let property stands for ${value} quotities in the co-ownership.`,
    quotitiesNone: "The let property is not part of a co-ownership.",
    meterLine: {
      individual:
        "For water, gas and electricity the property has individual meters.",
      collective:
        "For water, gas and electricity the property has no individual meters.",
      mixed:
        "For part of the water, gas and electricity the property has individual meters.",
    },
    meterCodes: (value) => `Meter numbers and EAN codes: ${value}.`,
    depositLines: (amount, newRegime, account) => [
      `The rental deposit amounts to ${amount}.`,
      newRegime
        ? "For a lease concluded or renewed from 1 November 2024, the Brussels Housing Code caps the deposit at two months of rent, in one of the five forms it lists. Only the progressive bank guarantee keeps a three month ceiling."
        : "For a lease concluded before 1 November 2024 the earlier regime applies, under which the deposit reaches three months of rent for some forms.",
      account === null
        ? "The parties designate the form of the deposit from within that list."
        : `The deposit sits on account ${account}.`,
    ],
    insuranceLine: (newRegime) =>
      newRegime
        ? "Since 1 November 2024, article 220/1 of the Brussels Housing Code makes the tenant's insurance against fire and water damage the statutory regime in the absence of a clause to the contrary. The parties may contract out of it."
        : "For a lease predating 1 November 2024 the tenant's insurance is not the statutory regime in the absence of a clause; it applies only where the parties agree it.",
    inventoryLines: [
      "The parties draw up an inventory on entry. A clause stating that the property is in good repair and well known to the parties does not count as an inventory (article 220 of the Brussels Housing Code).",
      "The parties may appoint one specialised third party together; that expert's fees are shared between them. A party that brings its own expert bears those costs alone.",
      "An inventory drawn up by one party or by its own expert can always be contested by the other party.",
      "Where individual meters exist, the entry and exit inventories carry the readings, the meter numbers and the EAN codes.",
      "Either party may require a contradictory exit inventory, at shared cost, drawn up after the tenant has vacated the premises and before the keys are handed back, and within one month of vacating at the latest.",
    ],
    terminationLines: {
      residential_long: [
        "The tenant may give notice at any time of three months. During the first three years an indemnity of three, two or one month of rent is due, and none after that (article 237, par. 5).",
        "The landlord may give notice for personal occupation at any time of six months (article 237, par. 2), for works at the end of a three year period (par. 3), and without motive at the end of the first or the second three year period on six months notice and nine or six months of indemnity (par. 4).",
        "This lease may exclude or limit each of those possibilities.",
      ],
      residential_short: [
        "The tenant may give notice at any time of three months and an indemnity of one month of rent. A lease of under six months cannot be terminated early at all.",
        "The landlord may give notice only after the first year, and only for personal or family occupation, on three months notice and against an indemnity of one month of rent. Notice for works and notice without motive do not apply to a short lease (article 238).",
      ],
      residential_lifetime: [
        "The lease lapses on the tenant's death.",
        "The tenant may give notice as for a nine year lease, of three months.",
        "Notice for personal occupation, notice for works and notice without motive are excluded, unless the parties decide otherwise (article 239, par. 2).",
      ],
    },
    registrationLines: [
      "Registering this lease is the landlord's obligation and happens within two months of signing.",
      "Since the Constitutional Court judgment of 3 April 2025, a Brussels lease is registered both federally through MyRent and regionally through IRISrent. Neither replaces the other.",
      "A Brussels lease that is not registered cannot be indexed.",
    ],
    annexLines: [
      "Article 218, par. 5 of the Brussels Housing Code requires the official explanatory annex to accompany the lease.",
      "That explanatory annex is a document of the Brussels Capital Region. It is not included in this electronic document. The landlord passes it to the tenant separately.",
    ],
  },
};

/** Given names without a gap where the second one was confirmed absent. */
function fullName(party: LeaseParty): string {
  const given = [party.firstName, party.secondGivenName]
    .filter((part) => (part ?? "").trim() !== "")
    .join(" ");
  return `${given} ${party.lastName}`.trim();
}

/**
 * One party as CBL art. 218 wants it: the complete identity. The Code names
 * neither a register number nor a birth date, so whatever the landlord has
 * answered is printed and nothing is demanded.
 */
function partyLine(
  party: LeaseParty,
  copy: BrusselsCopy,
  language: LetterLanguage,
): string {
  const parts: string[] = [];
  if (party.companyName) {
    parts.push(party.companyName);
    if (party.enterpriseNumber)
      parts.push(copy.enterprise(party.enterpriseNumber));
    if (party.domicile) parts.push(copy.registeredOffice(party.domicile));
    return `${parts.join(", ")}.`;
  }
  parts.push(fullName(party));
  if (party.domicile) parts.push(copy.domicile(party.domicile));
  if (party.nationalRegister) {
    parts.push(copy.register(party.nationalRegister));
  } else if (party.birthDate && party.birthPlace) {
    parts.push(
      copy.birth(formatLongDate(party.birthDate, language), party.birthPlace),
    );
  }
  return `${parts.join(", ")}.`;
}

/**
 * The charges, as CBL art. 218 wants them: the list with its amount, the
 * calculation basis, the calculation method where the charges are provisional,
 * and the quotities of the let property in a co-ownership. The quotities are
 * stated whatever the charges come to, because the Code asks for them
 * unconditionally and the empty string is the landlord's "no co-ownership".
 */
function chargesParagraphs(
  params: LeaseDocumentParams,
  copy: BrusselsCopy,
): string[] {
  const { money } = params;
  const out: string[] = [];
  if (money.monthlyCharges <= 0) {
    out.push(copy.chargesNone);
  } else {
    out.push(
      copy.chargesList(
        money.chargesBreakdown ?? "",
        formatEur(money.monthlyCharges),
      ),
    );
    out.push(
      money.chargesType === "provision" ? copy.basisProvision : copy.basisFixed,
    );
    if (money.chargesType === "provision" && money.chargesAllocation) {
      out.push(copy.allocationItem(money.chargesAllocation));
    }
  }
  out.push(
    money.quotities ? copy.quotitiesItem(money.quotities) : copy.quotitiesNone,
  );
  return out;
}

function meterParagraphs(
  params: LeaseDocumentParams,
  copy: BrusselsCopy,
): string[] {
  const kind: MetersKind = params.premises.metersKind ?? "collective";
  const out = [copy.meterLine[kind]];
  if (kind !== "collective" && params.premises.meters) {
    out.push(copy.meterCodes(params.premises.meters));
  }
  return out;
}

function brusselsArticles(
  params: LeaseDocumentParams,
  copy: BrusselsCopy,
  language: LetterLanguage,
): LeaseArticle[] {
  const leaseType = params.leaseType as ResidentialType;
  const newRegime = params.signingDate >= BRUSSELS_NEW_REGIME_FROM;

  const partyLines: string[] = [copy.landlordHeading];
  partyLines.push(partyLine(params.landlord, copy, language));
  partyLines.push(copy.tenantHeading);
  for (const tenant of params.tenants) {
    partyLines.push(partyLine(tenant, copy, language));
  }
  partyLines.push(copy.partiesClosing);

  const durationLines: string[] = [
    copy.natureLine[leaseType],
    copy.startLine(formatLongDate(params.startDate, language)),
  ];
  if (params.endDate) {
    durationLines.push(copy.endLine(formatLongDate(params.endDate, language)));
  }

  return [
    { title: copy.titles.parties, paragraphs: partyLines },
    {
      title: copy.titles.premises,
      paragraphs: copy.premisesLines(
        params.premises.addressLines.join(", "),
        params.premises.description ?? "",
      ),
    },
    { title: copy.titles.duration, paragraphs: durationLines },
    {
      title: copy.titles.rent,
      paragraphs: copy.rentLines(
        formatEur(params.money.monthlyRent),
        params.money.referenceRent ?? "",
        String(params.money.paymentDay),
      ),
    },
    { title: copy.titles.charges, paragraphs: chargesParagraphs(params, copy) },
    { title: copy.titles.meters, paragraphs: meterParagraphs(params, copy) },
    {
      title: copy.titles.deposit,
      paragraphs: copy.depositLines(
        formatEur(params.money.deposit),
        newRegime,
        params.money.depositAccount,
      ),
    },
    {
      title: copy.titles.insurance,
      paragraphs: [copy.insuranceLine(newRegime)],
    },
    { title: copy.titles.inventory, paragraphs: copy.inventoryLines },
    {
      title: copy.titles.termination,
      paragraphs: copy.terminationLines[leaseType],
    },
    { title: copy.titles.registration, paragraphs: copy.registrationLines },
    { title: copy.titles.annex, paragraphs: copy.annexLines },
  ];
}

function content(language: LetterLanguage): RegionLeaseContent {
  const copy = BRUSSELS_COPY[language];
  return {
    title: copy.title,
    articles: (params) => brusselsArticles(params, copy, language),
    signatureIntro: copy.signatureIntro,
    roleLabels: copy.roleLabels,
    optionalClausesHeading: copy.optionalClausesHeading,
  };
}

export const BRUSSELS_LEASE: RegionLeaseText = {
  nl: content("nl"),
  fr: content("fr"),
  de: content("de"),
  en: content("en"),
};
