/**
 * The wording of a Walloon residential lease, in four languages.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * It holds Walloon wording only, drafted against the decret du 15 mars 2018
 * relatif au bail d'habitation (arts. 3, 25/1, 27, 53 to 55 and 62), and no
 * paragraph here is a Flemish sentence with the article numbers swapped: the
 * two regions are two statutes and the test asserts they share no paragraph.
 *
 * The wording is a draft. The owner approves it per language before any
 * generated lease reaches a real tenant.
 *
 * Art. 3 par. 2 requires the official explanatory annex to accompany the
 * lease. Rentular does not hold that government document, so the text says
 * three things and no more: that the statute requires it, that it is not part
 * of this electronic document, and that the landlord hands it over separately.
 * It never says the annex is attached or forms part of the lease, and it does
 * not have the tenant acknowledge receiving something Rentular cannot know
 * was handed over.
 */

import {
  formatEur,
  formatLongDate,
  type LetterLanguage,
} from "../lib/belgianFormat";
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

interface WalloniaCopy {
  title: string;
  optionalClausesHeading: string;
  signatureIntro: string;
  roleLabels: { landlord: string; tenant: string };
  titles: {
    parties: string;
    nature: string;
    premises: string;
    duration: string;
    rent: string;
    charges: string;
    meters: string;
    epc: string;
    deposit: string;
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
  birth(date: string, place: string): string;
  partiesClosing: string;
  natureLine: Record<ResidentialType, string>;
  premisesLines(address: string, description: string): string[];
  startLine(date: string): string;
  endLine(date: string): string;
  rentLines(rent: string, day: string): string[];
  chargesNone: string;
  commonItem(value: string): string;
  commonNone: string;
  privateItem(value: string): string;
  privateNone: string;
  chargesFixed(amount: string): string;
  chargesProvision(amount: string): string;
  allocationItem(value: string): string;
  meterLine: Record<MetersKind, string>;
  epcLines(date: string, index: string): string[];
  depositLines(amount: string, account: string | null): string[];
  inventoryLines: string[];
  terminationLines: Record<ResidentialType, string[]>;
  registrationLines: string[];
  annexLines: string[];
}

const WALLONIA_COPY: Record<LetterLanguage, WalloniaCopy> = {
  nl: {
    title: "Woninghuurovereenkomst naar Waals recht",
    optionalClausesHeading: "Aanvullende bedingen van de partijen",
    signatureIntro:
      "De partijen verklaren deze overeenkomst te hebben gelezen en ondertekenen haar langs elektronische weg.",
    roleLabels: { landlord: "De verhuurder", tenant: "De huurder" },
    titles: {
      parties: "Identiteit van de partijen",
      nature: "Aard van de huurovereenkomst",
      premises: "Omschrijving van het verhuurde goed",
      duration: "Duur",
      rent: "Huurprijs zonder de kosten",
      charges: "Kosten en lasten",
      meters: "Meters",
      epc: "Energieprestatiecertificaat",
      deposit: "Huurwaarborg",
      inventory: "Plaatsbeschrijving",
      termination: "Einde van de huurovereenkomst",
      registration: "Registratie",
      annex: "Toelichtende bijlage bij de huurovereenkomst",
    },
    landlordHeading: "Tussen de verhuurder:",
    tenantHeading: "en de huurder:",
    domicile: (value) => `met woonplaats te ${value}`,
    registeredOffice: (value) => `met zetel te ${value}`,
    enterprise: (value) => `met ondernemingsnummer ${value}`,
    birth: (date, place) => `geboren op ${date} te ${place}`,
    partiesClosing:
      "De partijen sluiten deze overeenkomst onder het Waalse decreet van 15 maart 2018 betreffende de woninghuurovereenkomst.",
    natureLine: {
      residential_long:
        "Deze huurovereenkomst is een overeenkomst van negen jaar voor de hoofdverblijfplaats van de huurder, zoals artikel 55, par. 1 van het Waalse decreet van 15 maart 2018 die regelt.",
      residential_short:
        "Deze huurovereenkomst is een overeenkomst van korte duur in de zin van artikel 55, par. 6 van het Waalse decreet van 15 maart 2018. Haar duur bedraagt ten hoogste drie jaar en zij is binnen die drie jaar tweemaal verlengbaar.",
      residential_lifetime:
        "Deze huurovereenkomst is een levenslange overeenkomst in de zin van artikel 55, par. 8 van het Waalse decreet van 15 maart 2018.",
    },
    premisesLines: (address, description) => [
      `De verhuurder geeft het hierna omschreven goed, gelegen te ${address}, in huur aan de huurder.`,
      `De verhuring betreft ${description}.`,
      "Het goed is bestemd om de huurder tot woning te dienen.",
    ],
    startLine: (date) => `De huurovereenkomst treedt in werking op ${date}.`,
    endLine: (date) => `De huurovereenkomst loopt af op ${date}.`,
    rentLines: (rent, day) => [
      `De huurprijs bedraagt ${rent} per maand, zonder de kosten en de lasten.`,
      `De huurder betaalt de huurprijs maandelijks, uiterlijk op dag ${day} van de betrokken maand.`,
    ],
    chargesNone:
      "Naast de huurprijs draagt de huurder geen enkele kost en geen enkele last.",
    commonItem: (value) =>
      `Gemeenschappelijke kosten, aard en bedrag: ${value}.`,
    commonNone:
      "Gemeenschappelijke kosten: er zijn geen gemeenschappelijke kosten ten laste van de huurder.",
    privateItem: (value) => `Privatieve kosten, aard en bedrag: ${value}.`,
    privateNone:
      "Privatieve kosten: er zijn geen privatieve kosten ten laste van de huurder.",
    chargesFixed: (amount) =>
      `Wijze van aanrekening: de kosten en lasten worden aangerekend als een vast forfait van ${amount} per maand, dat niet tegen de werkelijke kosten wordt afgerekend.`,
    chargesProvision: (amount) =>
      `Wijze van aanrekening: de kosten en lasten worden aangerekend als een provisie van ${amount} per maand, die tegen de werkelijke kosten wordt afgerekend op voorlegging van de bewijsstukken.`,
    allocationItem: (value) =>
      `Wijze van berekening en verdeling van de provisies: ${value}.`,
    meterLine: {
      individual:
        "Het goed beschikt over individuele meters voor water, gas en elektriciteit.",
      collective:
        "Het goed beschikt niet over individuele meters: de meters van het gebouw zijn gemeenschappelijk.",
      mixed:
        "Het goed beschikt deels over individuele meters en deels over gemeenschappelijke meters van het gebouw.",
    },
    epcLines: (date, index) => [
      `Het laatste PEB-certificaat voor het goed dateert van ${date}.`,
      `De energieprestatie-index van het verhuurde goed bedraagt ${index}.`,
    ],
    depositLines: (amount, account) => [
      `De huurwaarborg die de huurder stelt, bedraagt ${amount}.`,
      "Artikel 62, par. 1 van het Waalse decreet van 15 maart 2018 beperkt de waarborg tot twee maanden huur.",
      account === null
        ? "De partijen kiezen de vorm van de waarborg binnen de vormen die dat artikel toelaat."
        : `De waarborg staat op de geblokkeerde rekening ${account}.`,
    ],
    inventoryLines: [
      "De partijen maken een gedetailleerde intredende plaatsbeschrijving op tegenspraak op, zoals artikel 27 van het Waalse decreet van 15 maart 2018 het voorschrijft.",
      "Stellen de partijen samen een deskundige aan, dan dragen zij de kosten gezamenlijk en in gelijke delen. Stelt één partij alleen een deskundige aan, dan draagt die partij de kosten daarvan.",
      "Artikel 25/1 van datzelfde decreet houdt elk beding voor niet geschreven dat de kosten van de tussenkomst van een derde ten laste van de huurder legt, tenzij de huurder die tussenkomst zelf heeft besteld.",
      "Elke partij kan een uittredende plaatsbeschrijving op tegenspraak vragen, op gedeelde kosten.",
    ],
    terminationLines: {
      residential_long: [
        "De huurder kan de overeenkomst op elk ogenblik opzeggen met drie maanden opzegging, tegen een vergoeding van drie, twee of één maand huur in de eerste drie jaar (artikel 55, par. 5).",
        "De verhuurder kan de overeenkomst alleen opzeggen op een van de gronden die artikel 55 opsomt: voor eigen bewoning of die van een familielid op elk ogenblik met zes maanden opzegging (par. 2), voor werken bij het einde van de eerste of de tweede driejarige periode met zes maanden opzegging (par. 3), en zonder motief bij het einde van de eerste of de tweede driejarige periode met zes maanden opzegging en negen of zes maanden vergoeding (par. 4).",
        "De partijen kunnen elk van die gronden uitsluiten of beperken, maar nooit uitbreiden.",
      ],
      residential_short: [
        "De huurder kan de overeenkomst op elk ogenblik opzeggen met drie maanden opzegging, tegen een vergoeding van één maand huur.",
        "De verhuurder kan de overeenkomst pas na het eerste jaar van de verhuring opzeggen, en alleen voor eigen bewoning of die van een familielid, met drie maanden opzegging en een vergoeding van één maand huur (artikel 55, par. 6, vijfde lid).",
        "Buiten die ene grond heeft de verhuurder geen vroegtijdige opzegging.",
      ],
      residential_lifetime: [
        "De overeenkomst eindigt bij het overlijden van de huurder.",
        "De huurder kan de overeenkomst tijdens zijn leven opzeggen volgens artikel 55, par. 5, met drie maanden opzegging en de vergoeding die die bepaling vaststelt.",
        "De opzeggingsgronden van de verhuurder uit artikel 55, par. 2 tot 4 gelden niet voor een levenslange overeenkomst, tenzij de partijen anders bepalen (artikel 55, par. 8).",
      ],
    },
    registrationLines: [
      "De registratie van deze overeenkomst rust op de verhuurder (artikel 53 van het Waalse decreet van 15 maart 2018).",
      "De verhuurder biedt de overeenkomst binnen twee maanden na de ondertekening ter registratie aan via MyRent. De registratie van een overeenkomst voor de hoofdverblijfplaats is kosteloos en de kosten van een laattijdige registratie zijn voor de verhuurder.",
      "Artikel 54 bepaalt dat de opzeggingstermijn en de vergoeding van de huurder niet gelden zolang een niet geregistreerde overeenkomst, na een ingebrekestelling om haar te registreren, niet geregistreerd is.",
    ],
    annexLines: [
      "Artikel 3, par. 2 van het Waalse decreet van 15 maart 2018 vereist dat de officiële toelichtende bijlage de huurovereenkomst vergezelt.",
      "Die toelichtende bijlage is een document van de Waalse overheid. Zij is niet in dit elektronische document opgenomen. De verhuurder overhandigt haar afzonderlijk aan de huurder.",
    ],
  },

  fr: {
    title: "Bail d'habitation de droit wallon",
    optionalClausesHeading: "Clauses particulières des parties",
    signatureIntro:
      "Les parties déclarent avoir lu le présent bail et le signent par voie électronique.",
    roleLabels: { landlord: "Le bailleur", tenant: "Le preneur" },
    titles: {
      parties: "Identité des parties",
      nature: "Nature du bail",
      premises: "Désignation du bien loué",
      duration: "Durée",
      rent: "Loyer hors charges",
      charges: "Frais et charges",
      meters: "Compteurs",
      epc: "Certificat de performance énergétique",
      deposit: "Garantie locative",
      inventory: "État des lieux",
      termination: "Fin du bail",
      registration: "Enregistrement",
      annex: "Annexe explicative au bail",
    },
    landlordHeading: "Entre le bailleur :",
    tenantHeading: "et le preneur :",
    // French past participles agree with the person, and a lease carries no
    // gender for its parties, so "domicilié"/"né" print masculine for every
    // tenant. Flanders already words it with constructions that do not
    // inflect; Wallonia now uses the same ones.
    domicile: (value) => `ayant son domicile à ${value}`,
    registeredOffice: (value) => `ayant son siège à ${value}`,
    enterprise: (value) => `portant le numéro d'entreprise ${value}`,
    birth: (date, place) => `date et lieu de naissance : ${date} à ${place}`,
    partiesClosing:
      "Les parties concluent le présent bail sous le décret wallon du 15 mars 2018 relatif au bail d'habitation.",
    natureLine: {
      residential_long:
        "Le présent bail est un bail de neuf ans portant sur la résidence principale du preneur, tel que l'article 55, par. 1 du décret wallon du 15 mars 2018 le règle.",
      residential_short:
        "Le présent bail est un bail de courte durée au sens de l'article 55, par. 6 du décret wallon du 15 mars 2018. Sa durée n'excède pas trois ans et il est prorogeable deux fois dans la limite de ces trois ans.",
      residential_lifetime:
        "Le présent bail est un bail à vie au sens de l'article 55, par. 8 du décret wallon du 15 mars 2018.",
    },
    premisesLines: (address, description) => [
      `Le bailleur donne en location au preneur le bien ci-après désigné, situé ${address}.`,
      `La location a pour objet ${description}.`,
      "Le bien est destiné à servir de logement au preneur.",
    ],
    startLine: (date) => `Le bail entre en vigueur le ${date}.`,
    endLine: (date) => `Le bail expire le ${date}.`,
    rentLines: (rent, day) => [
      `Le loyer s'élève à ${rent} par mois, hors frais et charges.`,
      `Le preneur paie le loyer mensuellement, au plus tard le jour ${day} du mois concerné.`,
    ],
    chargesNone:
      "En dehors du loyer, le preneur ne supporte aucun frais et aucune charge.",
    commonItem: (value) => `Charges communes, nature et montant : ${value}.`,
    commonNone:
      "Charges communes : aucune charge commune n'est mise à la charge du preneur.",
    privateItem: (value) => `Charges privatives, nature et montant : ${value}.`,
    privateNone:
      "Charges privatives : aucune charge privative n'est mise à la charge du preneur.",
    chargesFixed: (amount) =>
      `Mode d'imputation : les frais et charges sont imputés sous la forme d'un forfait fixe de ${amount} par mois, qui ne fait l'objet d'aucun décompte par rapport aux frais réels.`,
    chargesProvision: (amount) =>
      `Mode d'imputation : les frais et charges sont imputés sous la forme d'une provision de ${amount} par mois, qui fait l'objet d'un décompte par rapport aux frais réels sur présentation des pièces justificatives.`,
    allocationItem: (value) =>
      `Mode de calcul et de répartition des provisions : ${value}.`,
    meterLine: {
      individual:
        "Le bien dispose de compteurs individuels pour l'eau, le gaz et l'électricité.",
      collective:
        "Le bien ne dispose pas de compteurs individuels : les compteurs de l'immeuble sont collectifs.",
      mixed:
        "Le bien dispose en partie de compteurs individuels et en partie de compteurs collectifs de l'immeuble.",
    },
    epcLines: (date, index) => [
      `Le dernier certificat PEB du bien date du ${date}.`,
      `L'indice de performance énergétique du bien loué est de ${index}.`,
    ],
    depositLines: (amount, account) => [
      `La garantie locative constituée par le preneur s'élève à ${amount}.`,
      "L'article 62, par. 1 du décret wallon du 15 mars 2018 limite la garantie à deux mois de loyer.",
      account === null
        ? "Les parties choisissent la forme de la garantie parmi celles que cet article autorise."
        : `La garantie est placée sur le compte bloqué ${account}.`,
    ],
    inventoryLines: [
      "Les parties établissent un état des lieux d'entrée détaillé et contradictoire, comme l'article 27 du décret wallon du 15 mars 2018 le prescrit.",
      "Si les parties désignent ensemble un expert, elles en supportent les frais à frais communs et à parts égales. Si une seule partie désigne un expert, cette partie en supporte les frais.",
      "L'article 25/1 du même décret répute non écrite toute clause qui met à charge du preneur les frais d'intervention d'un tiers, sauf si le preneur est le commanditaire de cette intervention.",
      "Chaque partie peut exiger un état des lieux de sortie contradictoire, à frais partagés.",
    ],
    terminationLines: {
      residential_long: [
        "Le preneur peut résilier le bail à tout moment moyennant trois mois de congé, contre une indemnité de trois, deux ou un mois de loyer au cours des trois premières années (article 55, par. 5).",
        "Le bailleur ne peut résilier le bail que sur un des motifs que l'article 55 énumère : pour occupation personnelle ou par un membre de la famille à tout moment moyennant six mois de congé (par. 2), pour travaux à la fin du premier ou du deuxième triennat moyennant six mois de congé (par. 3), et sans motif à la fin du premier ou du deuxième triennat moyennant six mois de congé et neuf ou six mois d'indemnité (par. 4).",
        "Les parties peuvent exclure ou limiter chacun de ces motifs, jamais les étendre.",
      ],
      residential_short: [
        "Le preneur peut résilier le bail à tout moment moyennant trois mois de congé, contre une indemnité d'un mois de loyer.",
        "Le bailleur ne peut résilier le bail qu'après la première année de location, et uniquement pour occupation personnelle ou par un membre de la famille, moyennant trois mois de congé et une indemnité d'un mois de loyer (article 55, par. 6, alinéa 5).",
        "En dehors de ce seul motif, le bailleur ne dispose d'aucune résiliation anticipée.",
      ],
      residential_lifetime: [
        "Le bail prend fin au décès du preneur.",
        "Le preneur peut le résilier de son vivant selon l'article 55, par. 5, moyennant trois mois de congé et l'indemnité que cette disposition fixe.",
        "Les motifs de congé du bailleur des paragraphes 2 à 4 de l'article 55 ne s'appliquent pas à un bail à vie, sauf si les parties en disposent autrement (article 55, par. 8).",
      ],
    },
    registrationLines: [
      "L'enregistrement du présent bail incombe au bailleur (article 53 du décret wallon du 15 mars 2018).",
      "Le bailleur présente le bail à l'enregistrement dans les deux mois de la signature, par MyRent. L'enregistrement d'un bail de résidence principale est gratuit et les frais d'un enregistrement tardif sont à charge du bailleur.",
      "L'article 54 prévoit que le délai de congé et l'indemnité du preneur ne s'appliquent pas tant qu'un bail non enregistré ne l'est pas, après une mise en demeure de l'enregistrer.",
    ],
    annexLines: [
      "L'article 3, par. 2 du décret wallon du 15 mars 2018 exige que l'annexe explicative officielle accompagne le bail.",
      "Cette annexe explicative est un document de l'autorité wallonne. Elle n'est pas reprise dans le présent document électronique. Le bailleur la remet au preneur séparément.",
    ],
  },

  de: {
    title: "Wohnungsmietvertrag nach wallonischem Recht",
    optionalClausesHeading: "Besondere Klauseln der Parteien",
    signatureIntro:
      "Die Parteien erklären, diesen Mietvertrag gelesen zu haben, und unterzeichnen ihn auf elektronischem Weg.",
    roleLabels: { landlord: "Der Vermieter", tenant: "Der Mieter" },
    titles: {
      parties: "Identität der Parteien",
      nature: "Art des Mietvertrags",
      premises: "Bezeichnung der Mietsache",
      duration: "Dauer",
      rent: "Miete ohne Kosten und Lasten",
      charges: "Kosten und Lasten",
      meters: "Zähler",
      epc: "Energieausweis",
      deposit: "Mietkaution",
      inventory: "Wohnungsbeschreibung",
      termination: "Ende des Mietvertrags",
      registration: "Registrierung",
      annex: "Erläuternde Anlage zum Mietvertrag",
    },
    landlordHeading: "Zwischen dem Vermieter:",
    tenantHeading: "und dem Mieter:",
    domicile: (value) => `mit Wohnsitz in ${value}`,
    registeredOffice: (value) => `mit Sitz in ${value}`,
    enterprise: (value) => `mit der Unternehmensnummer ${value}`,
    birth: (date, place) => `geboren am ${date} in ${place}`,
    partiesClosing:
      "Die Parteien schließen diesen Mietvertrag unter dem wallonischen Dekret vom 15. März 2018 über den Wohnungsmietvertrag.",
    natureLine: {
      residential_long:
        "Dieser Mietvertrag ist ein Vertrag über neun Jahre über den Hauptwohnsitz des Mieters, wie ihn Artikel 55, Par. 1 des wallonischen Dekrets vom 15. März 2018 regelt.",
      residential_short:
        "Dieser Mietvertrag ist ein Vertrag von kurzer Dauer im Sinne von Artikel 55, Par. 6 des wallonischen Dekrets vom 15. März 2018. Seine Dauer übersteigt drei Jahre nicht und er ist innerhalb dieser drei Jahre zweimal verlängerbar.",
      residential_lifetime:
        "Dieser Mietvertrag ist ein lebenslanger Vertrag im Sinne von Artikel 55, Par. 8 des wallonischen Dekrets vom 15. März 2018.",
    },
    premisesLines: (address, description) => [
      `Der Vermieter vermietet dem Mieter die nachstehend bezeichnete Immobilie in ${address}.`,
      `Gegenstand der Vermietung ist ${description}.`,
      "Die Mietsache ist dazu bestimmt, dem Mieter als Wohnung zu dienen.",
    ],
    startLine: (date) => `Der Mietvertrag tritt am ${date} in Kraft.`,
    endLine: (date) => `Der Mietvertrag läuft am ${date} ab.`,
    rentLines: (rent, day) => [
      `Die Miete beläuft sich auf ${rent} pro Monat, ohne Kosten und Lasten.`,
      `Der Mieter zahlt die Miete monatlich, spätestens am Tag ${day} des betreffenden Monats.`,
    ],
    chargesNone:
      "Neben der Miete trägt der Mieter keinerlei Kosten und keinerlei Lasten.",
    commonItem: (value) => `Gemeinsame Kosten, Art und Betrag: ${value}.`,
    commonNone:
      "Gemeinsame Kosten: dem Mieter werden keine gemeinsamen Kosten auferlegt.",
    privateItem: (value) => `Private Kosten, Art und Betrag: ${value}.`,
    privateNone:
      "Private Kosten: dem Mieter werden keine privaten Kosten auferlegt.",
    chargesFixed: (amount) =>
      `Art der Anrechnung: die Kosten und Lasten werden als feste Pauschale von ${amount} pro Monat angerechnet, die nicht gegen die tatsächlichen Kosten abgerechnet wird.`,
    chargesProvision: (amount) =>
      `Art der Anrechnung: die Kosten und Lasten werden als Vorschuss von ${amount} pro Monat angerechnet, der unter Vorlage der Belege gegen die tatsächlichen Kosten abgerechnet wird.`,
    allocationItem: (value) =>
      `Art der Berechnung und der Verteilung der Vorschüsse: ${value}.`,
    meterLine: {
      individual:
        "Die Mietsache verfügt über eigene Zähler für Wasser, Gas und Strom.",
      collective:
        "Die Mietsache verfügt über keine eigenen Zähler: die Zähler des Gebäudes sind gemeinschaftlich.",
      mixed:
        "Die Mietsache verfügt teils über eigene Zähler und teils über gemeinschaftliche Zähler des Gebäudes.",
    },
    epcLines: (date, index) => [
      `Das letzte PEB-Zertifikat der Mietsache datiert vom ${date}.`,
      `Der Energieeffizienzindex der Mietsache beträgt ${index}.`,
    ],
    depositLines: (amount, account) => [
      `Die vom Mieter gestellte Mietkaution beläuft sich auf ${amount}.`,
      "Artikel 62, Par. 1 des wallonischen Dekrets vom 15. März 2018 begrenzt die Kaution auf zwei Monatsmieten.",
      account === null
        ? "Die Parteien wählen die Form der Kaution unter den Formen, die dieser Artikel zulässt."
        : `Die Kaution liegt auf dem gesperrten Konto ${account}.`,
    ],
    inventoryLines: [
      "Die Parteien erstellen eine ausführliche und im Widerspruchsverfahren aufgenommene Wohnungsbeschreibung beim Einzug, wie Artikel 27 des wallonischen Dekrets vom 15. März 2018 es vorschreibt.",
      "Bestellen die Parteien gemeinsam einen Sachverständigen, so tragen sie dessen Kosten gemeinsam und zu gleichen Teilen. Bestellt nur eine Partei einen Sachverständigen, so trägt diese Partei dessen Kosten.",
      "Artikel 25/1 desselben Dekrets hält jede Klausel für nicht geschrieben, die dem Mieter die Kosten der Hinzuziehung eines Dritten auferlegt, es sei denn, der Mieter hat diese Hinzuziehung selbst veranlasst.",
      "Jede Partei kann eine im Widerspruchsverfahren aufgenommene Wohnungsbeschreibung beim Auszug verlangen, zu geteilten Kosten.",
    ],
    terminationLines: {
      residential_long: [
        "Der Mieter kann den Vertrag jederzeit mit drei Monaten Kündigungsfrist kündigen, gegen eine Entschädigung von drei, zwei oder einer Monatsmiete in den ersten drei Jahren (Artikel 55, Par. 5).",
        "Der Vermieter kann den Vertrag nur aus einem der Gründe kündigen, die Artikel 55 aufzählt: zur Eigennutzung oder zur Nutzung durch ein Familienmitglied jederzeit mit sechs Monaten Kündigungsfrist (Par. 2), für Arbeiten zum Ende des ersten oder des zweiten Dreijahreszeitraums mit sechs Monaten Kündigungsfrist (Par. 3) und ohne Begründung zum Ende des ersten oder des zweiten Dreijahreszeitraums mit sechs Monaten Kündigungsfrist und neun oder sechs Monatsmieten Entschädigung (Par. 4).",
        "Die Parteien können jeden dieser Gründe ausschließen oder begrenzen, niemals erweitern.",
      ],
      residential_short: [
        "Der Mieter kann den Vertrag jederzeit mit drei Monaten Kündigungsfrist kündigen, gegen eine Entschädigung von einer Monatsmiete.",
        "Der Vermieter kann den Vertrag erst nach dem ersten Jahr der Vermietung kündigen, und nur zur Eigennutzung oder zur Nutzung durch ein Familienmitglied, mit drei Monaten Kündigungsfrist und einer Entschädigung von einer Monatsmiete (Artikel 55, Par. 6, Absatz 5).",
        "Außerhalb dieses einen Grundes steht dem Vermieter keine vorzeitige Kündigung zu.",
      ],
      residential_lifetime: [
        "Der Vertrag endet mit dem Tod des Mieters.",
        "Der Mieter kann ihn zu Lebzeiten nach Artikel 55, Par. 5 kündigen, mit drei Monaten Kündigungsfrist und der Entschädigung, die diese Bestimmung festlegt.",
        "Die Kündigungsgründe des Vermieters aus Artikel 55, Par. 2 bis 4 gelten für einen lebenslangen Vertrag nicht, sofern die Parteien nichts anderes bestimmen (Artikel 55, Par. 8).",
      ],
    },
    registrationLines: [
      "Die Registrierung dieses Mietvertrags obliegt dem Vermieter (Artikel 53 des wallonischen Dekrets vom 15. März 2018).",
      "Der Vermieter legt den Mietvertrag innerhalb von zwei Monaten nach der Unterzeichnung über MyRent zur Registrierung vor. Die Registrierung eines Hauptwohnsitzvertrags ist kostenlos und die Kosten einer verspäteten Registrierung trägt der Vermieter.",
      "Artikel 54 bestimmt, dass die Kündigungsfrist und die Entschädigung des Mieters nicht gelten, solange ein nicht registrierter Vertrag nach einer Inverzugsetzung zur Registrierung nicht registriert ist.",
    ],
    annexLines: [
      "Artikel 3, Par. 2 des wallonischen Dekrets vom 15. März 2018 verlangt, dass die amtliche erläuternde Anlage den Mietvertrag begleitet.",
      "Diese erläuternde Anlage ist ein Dokument der wallonischen Behörde. Sie ist in diesem elektronischen Dokument nicht enthalten. Der Vermieter übergibt sie dem Mieter gesondert.",
    ],
  },

  en: {
    title: "Residential lease under Walloon law",
    optionalClausesHeading: "Particular clauses of the parties",
    signatureIntro:
      "The parties declare that they have read this lease and sign it by electronic means.",
    roleLabels: { landlord: "The landlord", tenant: "The tenant" },
    titles: {
      parties: "Identity of the parties",
      nature: "Nature of the lease",
      premises: "Designation of the let property",
      duration: "Duration",
      rent: "Rent excluding charges",
      charges: "Costs and charges",
      meters: "Meters",
      epc: "Energy performance certificate",
      deposit: "Rental deposit",
      inventory: "Inventory of fixtures",
      termination: "End of the lease",
      registration: "Registration",
      annex: "Explanatory annex to the lease",
    },
    landlordHeading: "Between the landlord:",
    tenantHeading: "and the tenant:",
    domicile: (value) => `domiciled at ${value}`,
    registeredOffice: (value) => `having its seat at ${value}`,
    enterprise: (value) => `holding enterprise number ${value}`,
    birth: (date, place) => `born on ${date} in ${place}`,
    partiesClosing:
      "The parties conclude this lease under the Walloon decree of 15 March 2018 on the residential lease.",
    natureLine: {
      residential_long:
        "This lease is a nine year lease of the tenant's main residence, as article 55, par. 1 of the Walloon decree of 15 March 2018 governs it.",
      residential_short:
        "This lease is a short lease within the meaning of article 55, par. 6 of the Walloon decree of 15 March 2018. Its term does not exceed three years and it may be extended twice within those three years.",
      residential_lifetime:
        "This lease is a lifetime lease within the meaning of article 55, par. 8 of the Walloon decree of 15 March 2018.",
    },
    premisesLines: (address, description) => [
      `The landlord lets to the tenant the property designated below, at ${address}.`,
      `The letting has as its object ${description}.`,
      "The property is intended to serve as the tenant's dwelling.",
    ],
    startLine: (date) => `The lease comes into force on ${date}.`,
    endLine: (date) => `The lease expires on ${date}.`,
    rentLines: (rent, day) => [
      `The rent is ${rent} per month, excluding costs and charges.`,
      `The tenant pays the rent monthly, by day ${day} of the month concerned at the latest.`,
    ],
    chargesNone:
      "Apart from the rent, the tenant bears no costs and no charges whatsoever.",
    commonItem: (value) => `Common charges, nature and amount: ${value}.`,
    commonNone:
      "Common charges: no common charge is put to the tenant's account.",
    privateItem: (value) => `Private charges, nature and amount: ${value}.`,
    privateNone:
      "Private charges: no private charge is put to the tenant's account.",
    chargesFixed: (amount) =>
      `Method of charging: the costs and charges are charged as a fixed lump sum of ${amount} per month, which is not settled against the actual costs.`,
    chargesProvision: (amount) =>
      `Method of charging: the costs and charges are charged as a provision of ${amount} per month, which is settled against the actual costs on production of the supporting documents.`,
    allocationItem: (value) =>
      `Method of calculating and allocating the provisions: ${value}.`,
    meterLine: {
      individual:
        "The property has individual meters for water, gas and electricity.",
      collective:
        "The property has no individual meters: the meters of the building are collective.",
      mixed:
        "The property has individual meters in part and collective meters of the building in part.",
    },
    epcLines: (date, index) => [
      `The last PEB certificate of the property dates from ${date}.`,
      `The energy performance index of the let property is ${index}.`,
    ],
    depositLines: (amount, account) => [
      `The rental deposit lodged by the tenant is ${amount}.`,
      "Article 62, par. 1 of the Walloon decree of 15 March 2018 caps the deposit at two months of rent.",
      account === null
        ? "The parties choose the form of the deposit from the forms that article allows."
        : `The deposit is held on the blocked account ${account}.`,
    ],
    inventoryLines: [
      "The parties draw up a detailed entry inventory, contradictorily, as article 27 of the Walloon decree of 15 March 2018 prescribes.",
      "If the parties appoint an expert together, they bear the cost in common and in equal shares. If one party appoints an expert alone, that party bears the cost of it.",
      "Article 25/1 of the same decree deems unwritten any clause putting the cost of a third party's intervention to the tenant's account, unless the tenant commissioned that intervention.",
      "Either party may require a contradictory exit inventory, at shared cost.",
    ],
    terminationLines: {
      residential_long: [
        "The tenant may terminate the lease at any time on three months notice, against an indemnity of three, two or one month of rent during the first three years (article 55, par. 5).",
        "The landlord may terminate the lease only on one of the grounds article 55 lists: for occupation by the landlord or a family member at any time on six months notice (par. 2), for works at the end of the first or the second three year period on six months notice (par. 3), and without motive at the end of the first or the second three year period on six months notice and nine or six months of indemnity (par. 4).",
        "The parties may exclude or limit each of those grounds, never extend them.",
      ],
      residential_short: [
        "The tenant may terminate the lease at any time on three months notice, against an indemnity of one month of rent.",
        "The landlord may terminate the lease only after the first year of the letting, and only for occupation by the landlord or a family member, on three months notice and against an indemnity of one month of rent (article 55, par. 6, fifth paragraph).",
        "Apart from that single ground, the landlord has no early termination.",
      ],
      residential_lifetime: [
        "The lease ends on the tenant's death.",
        "The tenant may terminate it during their lifetime under article 55, par. 5, on three months notice and against the indemnity that provision sets.",
        "The landlord's grounds for notice in article 55, par. 2 to 4 do not apply to a lifetime lease, unless the parties provide otherwise (article 55, par. 8).",
      ],
    },
    registrationLines: [
      "Registering this lease falls on the landlord (article 53 of the Walloon decree of 15 March 2018).",
      "The landlord presents the lease for registration within two months of signing, through MyRent. Registering a main residence lease is free of charge and the cost of late registration falls on the landlord.",
      "Article 54 provides that the tenant's notice period and indemnity do not apply while an unregistered lease remains unregistered after a formal notice to register it.",
    ],
    annexLines: [
      "Article 3, par. 2 of the Walloon decree of 15 March 2018 requires the official explanatory annex to accompany the lease.",
      "That explanatory annex is a document of the Walloon authorities. It is not included in this electronic document. The landlord hands it to the tenant separately.",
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
 * One party as art. 3 par. 1 wants it: both given names, the domicile, and the
 * date and place of birth, with no national register route.
 */
function partyLine(
  party: LeaseParty,
  copy: WalloniaCopy,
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
  if (party.birthDate && party.birthPlace) {
    parts.push(
      copy.birth(formatLongDate(party.birthDate, language), party.birthPlace),
    );
  }
  return `${parts.join(", ")}.`;
}

/**
 * The charges, as art. 3 par. 1 wants them: four separate items, not one
 * sentence. An item the landlord confirmed as none is stated as such and never
 * dropped, because a reader has to be able to tell "none" from "not answered".
 */
function chargesParagraphs(
  params: LeaseDocumentParams,
  copy: WalloniaCopy,
): string[] {
  const { money } = params;
  if (money.monthlyCharges <= 0) return [copy.chargesNone];
  const amount = formatEur(money.monthlyCharges);
  const out: string[] = [
    money.chargesCommon === "" || money.chargesCommon === null
      ? copy.commonNone
      : copy.commonItem(money.chargesCommon),
    money.chargesPrivate === "" || money.chargesPrivate === null
      ? copy.privateNone
      : copy.privateItem(money.chargesPrivate),
    money.chargesType === "provision"
      ? copy.chargesProvision(amount)
      : copy.chargesFixed(amount),
  ];
  if (money.chargesType === "provision" && money.chargesAllocation) {
    out.push(copy.allocationItem(money.chargesAllocation));
  }
  return out;
}

function walloniaArticles(
  params: LeaseDocumentParams,
  copy: WalloniaCopy,
  language: LetterLanguage,
): LeaseArticle[] {
  const leaseType = params.leaseType as ResidentialType;

  const partyLines: string[] = [copy.landlordHeading];
  partyLines.push(partyLine(params.landlord, copy, language));
  partyLines.push(copy.tenantHeading);
  for (const tenant of params.tenants) {
    partyLines.push(partyLine(tenant, copy, language));
  }
  partyLines.push(copy.partiesClosing);

  const durationLines: string[] = [
    copy.startLine(formatLongDate(params.startDate, language)),
  ];
  if (params.endDate) {
    durationLines.push(copy.endLine(formatLongDate(params.endDate, language)));
  }

  return [
    { title: copy.titles.parties, paragraphs: partyLines },
    { title: copy.titles.nature, paragraphs: [copy.natureLine[leaseType]] },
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
        String(params.money.paymentDay),
      ),
    },
    { title: copy.titles.charges, paragraphs: chargesParagraphs(params, copy) },
    {
      title: copy.titles.meters,
      paragraphs: [copy.meterLine[params.premises.metersKind ?? "collective"]],
    },
    {
      title: copy.titles.epc,
      paragraphs: copy.epcLines(
        formatLongDate(params.premises.epcCertificateDate ?? "", language),
        params.premises.epcIndex ?? "",
      ),
    },
    {
      title: copy.titles.deposit,
      paragraphs: copy.depositLines(
        formatEur(params.money.deposit),
        params.money.depositAccount,
      ),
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
  const copy = WALLONIA_COPY[language];
  return {
    title: copy.title,
    articles: (params) => walloniaArticles(params, copy, language),
    signatureIntro: copy.signatureIntro,
    roleLabels: copy.roleLabels,
    optionalClausesHeading: copy.optionalClausesHeading,
  };
}

export const WALLONIA_LEASE: RegionLeaseText = {
  nl: content("nl"),
  fr: content("fr"),
  de: content("de"),
  en: content("en"),
};
