/**
 * The optional clause wording for a Brussels lease, in four languages.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * It holds Brussels wording only, drafted against the Code bruxellois du
 * Logement, Title XI, as amended by the ordonnance of 4 April 2024. Nothing
 * here is adapted from another region's module.
 *
 * Several provisions of that ordonnance apply only to leases concluded or
 * renewed from 1 November 2024. Where a clause restates one of them, the entry
 * says which regime it restates, because a tenant reading the clause is
 * entitled to know whether it adds anything.
 *
 * The wording is a draft. The owner approves it per language before any
 * generated lease reaches a real tenant.
 *
 * `{expert}` is replaced with the appointed expert's name by `clauseText`.
 *
 * The entries for clauses that are void or not offered on a Brussels lease
 * exist so that every clause id has an entry in every language. They are never
 * printed: `selectPrintableClauses` refuses them before any text is looked up.
 */

import type { RegionClauseText } from "./leaseClauseText";

export const BRUSSELS_CLAUSE_TEXT: RegionClauseText = {
  pets_banned: {
    nl: {
      title: "Verbod op gezelschapsdieren",
      paragraphs: [
        "De huurder houdt geen gezelschapsdieren in het gehuurde pand.",
        "Dit beding kan alleen worden opgenomen in een overeenkomst die vóór 1 november 2024 werd gesloten of hernieuwd. Voor latere overeenkomsten verklaart artikel 218/1 van de Brusselse Huisvestingscode elk beding dat het houden van een gezelschapsdier louter en eenvoudig verbiedt ongeldig.",
      ],
    },
    fr: {
      title: "Interdiction des animaux de compagnie",
      paragraphs: [
        "Le preneur ne détient pas d'animaux de compagnie dans les lieux loués.",
        "Cette stipulation ne peut figurer que dans un bail conclu ou renouvelé avant le 1er novembre 2024. Pour les baux postérieurs, l'article 218/1 du Code bruxellois du Logement frappe de nullité toute disposition interdisant purement et simplement la détention d'un animal de compagnie.",
      ],
    },
    de: {
      title: "Verbot von Haustieren",
      paragraphs: [
        "Der Mieter hält keine Haustiere in den Mieträumen.",
        "Diese Bestimmung darf nur in einem Vertrag stehen, der vor dem 1. November 2024 geschlossen oder erneuert wurde. Für spätere Verträge erklärt Artikel 218/1 des Brüsseler Wohngesetzbuchs jede Bestimmung für ungültig, die das Halten eines Haustiers schlicht und einfach untersagt.",
      ],
    },
    en: {
      title: "Pets prohibited",
      paragraphs: [
        "The tenant keeps no pets in the let premises.",
        "This stipulation may appear only in a lease concluded or renewed before 1 November 2024. For later leases, article 218/1 of the Brussels Housing Code invalidates any provision that purely and simply prohibits the keeping of a pet.",
      ],
    },
  },

  pets_conditional: {
    nl: {
      title: "Gezelschapsdieren onder voorwaarde",
      paragraphs: [
        "Het houden van een gezelschapsdier in het gehuurde pand is toegestaan op voorwaarde dat het geen burenhinder veroorzaakt en het pand niet beschadigt. Artikel 218/1 van de Brusselse Huisvestingscode staat die voorwaarde uitdrukkelijk toe.",
        "Op redelijke gronden, verbonden aan de omvang of de ligging van het pand, kan de overeenkomst het aantal of de soort van de dieren beperken.",
      ],
    },
    fr: {
      title: "Animaux de compagnie sous condition",
      paragraphs: [
        "La détention d'un animal de compagnie dans les lieux loués est admise à la condition qu'elle n'entraîne pas de nuisance pour le voisinage et qu'elle n'endommage pas les lieux. L'article 218/1 du Code bruxellois du Logement autorise expressément cette condition.",
        "Pour des motifs raisonnables tenant à la taille ou à la situation des lieux, le bail peut limiter le nombre ou l'espèce des animaux.",
      ],
    },
    de: {
      title: "Haustiere unter Bedingung",
      paragraphs: [
        "Das Halten eines Haustiers in den Mieträumen ist unter der Bedingung zulässig, dass es keine Belästigung der Nachbarschaft verursacht und die Räume nicht beschädigt. Artikel 218/1 des Brüsseler Wohngesetzbuchs lässt diese Bedingung ausdrücklich zu.",
        "Aus vernünftigen Gründen, die mit der Grösse oder der Lage der Räume zusammenhängen, kann der Vertrag die Zahl oder die Art der Tiere begrenzen.",
      ],
    },
    en: {
      title: "Pets subject to a condition",
      paragraphs: [
        "Keeping a pet in the let premises is allowed on condition that it causes no nuisance to the neighbourhood and does not damage the premises. Article 218/1 of the Brussels Housing Code expressly allows that condition.",
        "On reasonable grounds relating to the size or the location of the premises, the lease may limit the number or the species of animals.",
      ],
    },
  },

  tenant_year_one_no_indemnity: {
    nl: {
      title: "Opzegging door de huurder in het eerste jaar, zonder vergoeding",
      paragraphs: [
        "De huurder kan de overeenkomst op ieder tijdstip opzeggen met een termijn van drie maanden, overeenkomstig artikel 237, paragraaf 5, van de Brusselse Huisvestingscode.",
        "De verhuurder verzaakt aan de vergoeding die hij voor een opzegging in het eerste jaar kan vorderen.",
        "De verzaking slaat enkel op die vergoeding. De opzeggingstermijn blijft drie maanden.",
      ],
    },
    fr: {
      title: "Congé du preneur la première année, sans indemnité",
      paragraphs: [
        "Le preneur peut donner congé à tout moment moyennant un délai de trois mois, conformément à l'article 237, paragraphe 5, du Code bruxellois du Logement.",
        "Le bailleur renonce à l'indemnité qu'il peut réclamer pour un congé donné durant la première année.",
        "La renonciation ne porte que sur cette indemnité. Le délai de congé demeure de trois mois.",
      ],
    },
    de: {
      title: "Kündigung durch den Mieter im ersten Jahr, ohne Entschädigung",
      paragraphs: [
        "Der Mieter kann den Vertrag jederzeit mit einer Frist von drei Monaten kündigen, gemäss Artikel 237 Paragraf 5 des Brüsseler Wohngesetzbuchs.",
        "Der Vermieter verzichtet auf die Entschädigung, die er für eine Kündigung im ersten Jahr verlangen kann.",
        "Der Verzicht betrifft nur diese Entschädigung. Die Kündigungsfrist bleibt bei drei Monaten.",
      ],
    },
    en: {
      title: "Notice by the tenant in the first year, without an indemnity",
      paragraphs: [
        "The tenant may give notice at any time on a three month period, under article 237, paragraph 5, of the Brussels Housing Code.",
        "The landlord renounces the indemnity claimable for notice given during the first year.",
        "The renunciation covers that indemnity alone. The notice period remains three months.",
      ],
    },
  },

  landlord_year_one_exit: {
    nl: {
      title: "Opzegging door de verhuurder in het eerste jaar",
      paragraphs: [
        "Dit beding is in een Brusselse huurovereenkomst ongeldig: de artikelen 237 en volgende van de Brusselse Huisvestingscode staan de verhuurder toe zijn opzeggingsmogelijkheden te beperken, niet er een bij te maken. Het wordt nooit afgedrukt en staat hier uitsluitend zodat elk beding in elke taal een ingang heeft.",
      ],
    },
    fr: {
      title: "Congé du bailleur la première année",
      paragraphs: [
        "Cette stipulation est nulle dans un bail bruxellois: les articles 237 et suivants du Code bruxellois du Logement permettent au bailleur de restreindre ses facultés de congé, non d'en ajouter une. Elle n'est jamais imprimée et ne figure ici que pour que chaque stipulation dispose d'une entrée dans chaque langue.",
      ],
    },
    de: {
      title: "Kündigung durch den Vermieter im ersten Jahr",
      paragraphs: [
        "Diese Bestimmung ist in einem Brüsseler Mietvertrag nichtig: die Artikel 237 ff. des Brüsseler Wohngesetzbuchs erlauben dem Vermieter, seine Kündigungsmöglichkeiten einzuschränken, nicht eine hinzuzufügen. Sie wird nie gedruckt und steht hier ausschliesslich, damit jede Bestimmung in jeder Sprache einen Eintrag hat.",
      ],
    },
    en: {
      title: "Notice by the landlord in the first year",
      paragraphs: [
        "This stipulation is void in a Brussels lease: articles 237 and following of the Brussels Housing Code let the landlord cut back the grounds on which notice may be given, not add one. It is never printed and appears here solely so that every stipulation has an entry in every language.",
      ],
    },
  },

  inventory_fixed_expert: {
    nl: {
      title: "Eén gespecialiseerde derde voor de twee plaatsbeschrijvingen",
      paragraphs: [
        "De partijen komen overeen, overeenkomstig artikel 220 van de Brusselse Huisvestingscode, één gespecialiseerde derde aan te stellen, te weten {expert}, voor de plaatsbeschrijving bij intrede en voor die bij uittrede. {expert} wordt door de twee partijen samen aangesteld en niet door één van hen.",
        "De erelonen van die derde worden onder de partijen verdeeld, elk voor gelijke delen. Een plaatsbeschrijving die door één partij of door een door haar alleen aangestelde deskundige wordt opgemaakt, kan door de andere partij steeds worden betwist; de gezamenlijke aanstelling strekt er juist toe die betwisting te vermijden.",
        "Beide plaatsbeschrijvingen vermelden de meterstanden, de meternummers en de EAN-codes van de individuele meters voor water, gas en elektriciteit, zoals de Code voorschrijft waar zulke meters bestaan. De plaatsbeschrijving bij intrede wordt opgemaakt terwijl het pand onbewoond is, of binnen de eerste maand van de bewoning; de plaatsbeschrijving bij uittrede wordt opgemaakt nadat de huurder het pand heeft verlaten en vóór de teruggave van de sleutels, en uiterlijk binnen de maand na dat vertrek.",
        "Is {expert} niet meer beschikbaar of heeft deze de activiteit gestaakt op het ogenblik waarop een plaatsbeschrijving moet worden opgemaakt, dan stellen de partijen binnen vijftien dagen samen een andere gespecialiseerde derde aan, bij voorkeur een landmeter of een architect. Bij gebrek aan overeenstemming wendt de meest gerede partij zich tot de vrederechter.",
        "De vaststelling van {expert} bindt de partijen onderling. Zij kan voor de rechter worden aangevochten wegens een kennelijke vergissing of wegens een onbillijke beoordeling.",
      ],
    },
    fr: {
      title: "Un seul tiers spécialisé pour les deux états des lieux",
      paragraphs: [
        "Les parties conviennent, conformément à l'article 220 du Code bruxellois du Logement, de désigner un seul tiers spécialisé, à savoir {expert}, pour l'état des lieux d'entrée et pour celui de sortie. {expert} est désigné par les deux parties ensemble et non par l'une d'elles.",
        "Les honoraires de ce tiers sont partagés entre les parties, chacune pour parts égales. Un état des lieux établi par une seule partie, ou par un expert désigné par elle seule, peut toujours être contesté par l'autre; la désignation conjointe vise précisément à éviter cette contestation.",
        "Les deux états des lieux mentionnent les relevés des compteurs, les numéros de compteur et les codes EAN des compteurs individuels d'eau, de gaz et d'électricité, comme le Code l'impose là où de tels compteurs existent. L'état des lieux d'entrée est établi alors que les lieux sont inoccupés, ou dans le premier mois de l'occupation; celui de sortie est établi après la libération des lieux par le preneur et avant la remise des clés, et au plus tard dans le mois de cette libération.",
        "Si {expert} est indisponible ou a cessé son activité au moment où un état des lieux doit être établi, les parties désignent ensemble, dans les quinze jours, un autre tiers spécialisé, de préférence un géomètre ou un architecte. À défaut d'accord, la partie la plus diligente s'adresse au juge de paix.",
        "Le constat de {expert} lie les parties entre elles. Il peut être contesté devant le juge en cas d'erreur manifeste ou d'appréciation inéquitable.",
      ],
    },
    de: {
      title: "Ein einziger spezialisierter Dritter für beide Zustandsberichte",
      paragraphs: [
        "Die Parteien vereinbaren gemäss Artikel 220 des Brüsseler Wohngesetzbuchs, einen einzigen spezialisierten Dritten zu bestellen, nämlich {expert}, für den Einzugs- und für den Auszugszustandsbericht. {expert} wird von beiden Parteien gemeinsam bestellt und nicht von einer von ihnen.",
        "Die Honorare dieses Dritten werden zwischen den Parteien aufgeteilt, jede zu gleichen Teilen. Ein von einer Partei allein, oder von einem allein durch sie bestellten Sachverständigen aufgenommener Bericht kann von der anderen Partei stets bestritten werden; die gemeinsame Bestellung soll genau das vermeiden.",
        "Beide Zustandsberichte führen die Zählerstände, die Zählernummern und die EAN-Codes der individuellen Zähler für Wasser, Gas und Strom an, wie es das Gesetzbuch dort vorschreibt, wo solche Zähler bestehen. Der Einzugsbericht wird aufgenommen, solange die Räume unbewohnt sind, oder im ersten Monat der Nutzung; der Auszugsbericht wird aufgenommen, nachdem der Mieter die Räume geräumt hat und vor der Rückgabe der Schlüssel, spätestens einen Monat nach dieser Räumung.",
        "Ist {expert} nicht mehr verfügbar oder hat die Tätigkeit eingestellt, wenn ein Zustandsbericht aufzunehmen ist, so bestellen die Parteien binnen fünfzehn Tagen gemeinsam einen anderen spezialisierten Dritten, vorzugsweise einen Vermessungsingenieur oder einen Architekten. Fehlt eine Einigung, so wendet sich die zuerst handelnde Partei an den Friedensrichter.",
        "Die Feststellung von {expert} bindet die Parteien untereinander. Sie kann vor Gericht wegen eines offensichtlichen Irrtums oder wegen einer unbilligen Beurteilung angefochten werden.",
      ],
    },
    en: {
      title: "A single specialised third party for both inventories",
      paragraphs: [
        "The parties agree, under article 220 of the Brussels Housing Code, to appoint a single specialised third party, namely {expert}, for the entry inventory and for the exit inventory. {expert} is appointed by both parties together and not by either of them.",
        "That third party's fees are shared between the parties, each in equal shares. An inventory drawn up by one party, or by an expert appointed by that party alone, may always be contested by the other; the joint appointment exists precisely to avoid that contest.",
        "Both inventories state the meter readings, the meter numbers and the EAN codes of the individual water, gas and electricity meters, as the Code requires wherever such meters exist. The entry inventory is drawn up while the premises are unoccupied, or within the first month of occupation; the exit inventory is drawn up after the tenant has vacated the premises and before the keys are handed back, and at the latest within one month of that vacating.",
        "Where {expert} is no longer available or has ceased trading when an inventory falls due, the parties jointly appoint another specialised third party within fifteen days, preferably a surveyor or an architect. Failing agreement, the more diligent party applies to the justice of the peace.",
        "The finding of {expert} binds the parties between themselves. It may be contested before a court for a manifest error or for an unfair appraisal.",
      ],
    },
  },

  subletting_banned: {
    nl: {
      title: "Onderverhuring en overdracht van de overeenkomst",
      paragraphs: [
        "Onderverhuring van het gehuurde pand, geheel of gedeeltelijk, en overdracht van de overeenkomst zijn uitgesloten zonder de schriftelijke en voorafgaande instemming van de verhuurder.",
        "Stemt de verhuurder in, dan blijft de huurder jegens hem de enige schuldenaar van de huurprijs en van de lasten.",
      ],
    },
    fr: {
      title: "Sous-location et cession du bail",
      paragraphs: [
        "La sous-location des lieux loués, en tout ou en partie, et la cession du bail sont exclues sans le consentement écrit et préalable du bailleur.",
        "Si le bailleur consent, le preneur demeure à son égard le seul débiteur du loyer et des charges.",
      ],
    },
    de: {
      title: "Untervermietung und Vertragsübertragung",
      paragraphs: [
        "Die Untervermietung der Mieträume, ganz oder teilweise, und die Übertragung des Vertrags sind ohne die schriftliche und vorherige Einwilligung des Vermieters ausgeschlossen.",
        "Willigt der Vermieter ein, so bleibt der Mieter ihm gegenüber der alleinige Schuldner der Miete und der Lasten.",
      ],
    },
    en: {
      title: "Subletting and assignment of the lease",
      paragraphs: [
        "Subletting the let premises, in whole or in part, and assigning the lease are excluded without the landlord's written and prior consent.",
        "Where the landlord consents, the tenant remains the sole debtor of the rent and the charges towards the landlord.",
      ],
    },
  },

  tenant_insurance: {
    nl: {
      title: "Verzekering tegen brand en waterschade",
      paragraphs: [
        "De huurder is verzekerd tegen brand en waterschade voor het gehuurde pand en legt het bewijs daarvan jaarlijks aan de verhuurder voor.",
        "Dit beding herneemt de regel die artikel 220/1 van de Brusselse Huisvestingscode van rechtswege oplegt voor elke overeenkomst die vanaf 1 november 2024 wordt gesloten of hernieuwd. Het voegt er niets aan toe en strekt er enkel toe de verplichting zichtbaar te maken voor wie de overeenkomst leest.",
      ],
    },
    fr: {
      title: "Assurance contre l'incendie et les dégâts des eaux",
      paragraphs: [
        "Le preneur est assuré contre l'incendie et les dégâts des eaux pour les lieux loués et en produit annuellement la preuve au bailleur.",
        "Cette stipulation reprend la règle que l'article 220/1 du Code bruxellois du Logement impose de plein droit à tout bail conclu ou renouvelé à partir du 1er novembre 2024. Elle n'y ajoute rien et vise seulement à rendre l'obligation visible pour qui lit le bail.",
      ],
    },
    de: {
      title: "Versicherung gegen Brand und Wasserschäden",
      paragraphs: [
        "Der Mieter ist gegen Brand und Wasserschäden für die Mieträume versichert und legt dem Vermieter jährlich den Nachweis darüber vor.",
        "Diese Bestimmung wiederholt die Regel, die Artikel 220/1 des Brüsseler Wohngesetzbuchs von Rechts wegen für jeden ab dem 1. November 2024 geschlossenen oder erneuerten Vertrag vorschreibt. Sie fügt nichts hinzu und soll die Pflicht nur für den sichtbar machen, der den Vertrag liest.",
      ],
    },
    en: {
      title: "Insurance against fire and water damage",
      paragraphs: [
        "The tenant is insured against fire and water damage for the let premises and produces proof of it to the landlord each year.",
        "This stipulation restates the rule that article 220/1 of the Brussels Housing Code imposes by operation of law on every lease concluded or renewed from 1 November 2024. It adds nothing to it and serves only to make the obligation visible to whoever reads the lease.",
      ],
    },
  },

  smoking_banned: {
    nl: {
      title: "Niet roken in het pand",
      paragraphs: [
        "Het is verboden te roken in het gehuurde pand en in de gemeenschappelijke delen van het gebouw.",
        "Verkleuring en geurhinder die uit het roken voortvloeien, worden bij de plaatsbeschrijving bij uittrede als schade en niet als ouderdom aangerekend.",
      ],
    },
    fr: {
      title: "Ne pas fumer dans les lieux",
      paragraphs: [
        "Il est interdit de fumer dans les lieux loués et dans les parties communes de l'immeuble.",
        "Le jaunissement et les odeurs qui résultent du tabac sont comptés comme dégradation, et non comme vétusté, lors de l'état des lieux de sortie.",
      ],
    },
    de: {
      title: "Nicht rauchen in den Räumen",
      paragraphs: [
        "Das Rauchen in den Mieträumen und in den gemeinschaftlichen Teilen des Gebäudes ist untersagt.",
        "Verfärbungen und Gerüche, die vom Rauchen herrühren, werden beim Auszugszustandsbericht als Beschädigung und nicht als Alterung angerechnet.",
      ],
    },
    en: {
      title: "No smoking on the premises",
      paragraphs: [
        "Smoking is forbidden in the let premises and in the common parts of the building.",
        "Yellowing and smells arising from tobacco are counted as damage, and not as age, when the exit inventory is drawn up.",
      ],
    },
  },

  garden_maintenance: {
    nl: {
      title: "Tuin, kleine herstellingen en onderhoud",
      paragraphs: [
        "Beschikt het pand over een tuin, een terras of een koer, dan houdt de huurder die in orde: het gras, de beplanting en de afvoeren van het regenwater.",
        "De verdeling van de herstellingen volgt artikel 223 van de Brusselse Huisvestingscode en de lijst van kleine herstellingen die de Brusselse Hoofdstedelijke Regering vaststelt. Herstellingen die uit ouderdom, een gebrek van het gebouw of overmacht voortvloeien, komen de verhuurder toe.",
      ],
    },
    fr: {
      title: "Jardin, petites réparations et entretien",
      paragraphs: [
        "Si les lieux comportent un jardin, une terrasse ou une cour, le preneur les tient en ordre: la pelouse, les plantations et les évacuations des eaux de pluie.",
        "La répartition des réparations suit l'article 223 du Code bruxellois du Logement et la liste des petites réparations arrêtée par le Gouvernement de la Région de Bruxelles-Capitale. Les réparations résultant de la vétusté, d'un vice de l'immeuble ou de la force majeure incombent au bailleur.",
      ],
    },
    de: {
      title: "Garten, kleine Reparaturen und Instandhaltung",
      paragraphs: [
        "Verfügen die Räume über einen Garten, eine Terrasse oder einen Hof, so hält der Mieter diese in Ordnung: den Rasen, die Bepflanzung und die Abläufe des Regenwassers.",
        "Die Aufteilung der Reparaturen folgt Artikel 223 des Brüsseler Wohngesetzbuchs und der von der Regierung der Region Brüssel-Hauptstadt festgelegten Liste der kleinen Reparaturen. Reparaturen, die auf Alterung, einen Mangel des Gebäudes oder höhere Gewalt zurückgehen, obliegen dem Vermieter.",
      ],
    },
    en: {
      title: "Garden, small repairs and upkeep",
      paragraphs: [
        "Where the premises include a garden, a terrace or a yard, the tenant keeps them in order: the lawn, the planting and the rainwater drains.",
        "The split of repairs follows article 223 of the Brussels Housing Code and the list of small repairs set by the Government of the Brussels-Capital Region. Repairs arising from age, from a defect of the building or from force majeure fall to the landlord.",
      ],
    },
  },

  inventory_deadline: {
    nl: {
      title:
        "Termijn waarbinnen de plaatsbeschrijving bij intrede wordt opgemaakt",
      paragraphs: [
        "De partijen maken de plaatsbeschrijving bij intrede op terwijl het pand onbewoond is, of binnen de eerste maand waarin de huurder erover beschikt. Zij spreken de datum af uiterlijk bij de overhandiging van de sleutels.",
        "Een beding dat het pand als in goede staat en bij de partijen bekend omschrijft, geldt niet als plaatsbeschrijving. Deze termijn kan niet worden verlengd.",
      ],
    },
    fr: {
      title: "Délai dans lequel l'état des lieux d'entrée est établi",
      paragraphs: [
        "Les parties établissent l'état des lieux d'entrée alors que les lieux sont inoccupés, ou dans le premier mois durant lequel le preneur en dispose. Elles en conviennent au plus tard lors de la remise des clés.",
        "Une clause décrivant les lieux comme étant en bon état et bien connus des parties ne vaut pas état des lieux. Ce délai ne peut être prolongé.",
      ],
    },
    de: {
      title: "Frist, in der der Einzugszustandsbericht aufgenommen wird",
      paragraphs: [
        "Die Parteien nehmen den Einzugszustandsbericht auf, solange die Räume unbewohnt sind, oder im ersten Monat, in dem der Mieter über sie verfügt. Sie vereinbaren den Termin spätestens bei der Übergabe der Schlüssel.",
        "Eine Bestimmung, die die Räume als in gutem Zustand und den Parteien wohlbekannt beschreibt, gilt nicht als Zustandsbericht. Diese Frist kann nicht verlängert werden.",
      ],
    },
    en: {
      title: "Period within which the entry inventory is drawn up",
      paragraphs: [
        "The parties draw up the entry inventory while the premises are unoccupied, or within the first month during which the tenant has the use of them. They agree the date at the latest when the keys change hands.",
        "A clause describing the premises as being in good repair and well known to the parties does not count as an inventory. This period cannot be extended.",
      ],
    },
  },

  tenant_works: {
    nl: {
      title: "Werken en inrichtingen door de huurder",
      paragraphs: [
        "De huurder brengt geen wijzigingen aan de structuur, aan de indeling of aan de technische installaties van het pand aan zonder voorafgaande schriftelijke instemming van de verhuurder.",
        "Dit beding doet geen afbreuk aan de werken die de verhuurder op grond van artikel 221 van de Brusselse Huisvestingscode mag uitvoeren met het oog op de energieprestatie of de toegankelijkheid van het gebouw, noch aan de verplichting van de huurder om die werken te dulden.",
      ],
    },
    fr: {
      title: "Travaux et aménagements par le preneur",
      paragraphs: [
        "Le preneur n'apporte aucune modification à la structure, à la distribution ou aux installations techniques des lieux sans le consentement écrit préalable du bailleur.",
        "La présente stipulation ne porte pas atteinte aux travaux que le bailleur peut réaliser en vertu de l'article 221 du Code bruxellois du Logement en vue de la performance énergétique ou de l'accessibilité de l'immeuble, ni à l'obligation du preneur de les tolérer.",
      ],
    },
    de: {
      title: "Arbeiten und Einrichtungen durch den Mieter",
      paragraphs: [
        "Der Mieter nimmt ohne vorherige schriftliche Einwilligung des Vermieters keine Änderungen an der Struktur, an der Aufteilung oder an den technischen Anlagen der Räume vor.",
        "Diese Bestimmung berührt weder die Arbeiten, die der Vermieter nach Artikel 221 des Brüsseler Wohngesetzbuchs im Hinblick auf die Energieeffizienz oder die Zugänglichkeit des Gebäudes ausführen darf, noch die Pflicht des Mieters, sie zu dulden.",
      ],
    },
    en: {
      title: "Works and fitting out by the tenant",
      paragraphs: [
        "The tenant makes no change to the structure, the layout or the technical installations of the premises without the landlord's prior written consent.",
        "This stipulation does not affect the works the landlord may carry out under article 221 of the Brussels Housing Code for the energy performance or the accessibility of the building, nor the tenant's duty to tolerate them.",
      ],
    },
  },

  house_rules: {
    nl: {
      title: "Huisregels en de mede-eigendom",
      paragraphs: [
        "De huurder houdt zich aan de huisregels van het gebouw en aan de beslissingen van de mede-eigendom die het gebruik van het pand en van de gemeenschappelijke delen regelen, voor zover zij hem bij de ondertekening of nadien zijn meegedeeld.",
        "Een regel die pas na de ondertekening wordt aangenomen, kan de huurder slechts worden tegengeworpen vanaf de mededeling ervan.",
      ],
    },
    fr: {
      title: "Règles de l'immeuble et copropriété",
      paragraphs: [
        "Le preneur se conforme aux règles de l'immeuble et aux décisions de la copropriété qui régissent l'usage des lieux et des parties communes, pour autant qu'elles lui aient été communiquées à la signature ou par la suite.",
        "Une règle adoptée après la signature n'est opposable au preneur qu'à compter de sa communication.",
      ],
    },
    de: {
      title: "Hausregeln und Eigentümergemeinschaft",
      paragraphs: [
        "Der Mieter hält sich an die Hausregeln des Gebäudes und an die Beschlüsse der Eigentümergemeinschaft, die die Nutzung der Räume und der gemeinschaftlichen Teile regeln, soweit sie ihm bei der Unterzeichnung oder danach mitgeteilt wurden.",
        "Eine erst nach der Unterzeichnung angenommene Regel kann dem Mieter erst ab ihrer Mitteilung entgegengehalten werden.",
      ],
    },
    en: {
      title: "Building rules and the co-ownership",
      paragraphs: [
        "The tenant abides by the building's rules and by the decisions of the co-ownership governing the use of the premises and of the common parts, so far as they were communicated to the tenant on signing or afterwards.",
        "A rule adopted after signing may be relied on against the tenant only from the moment it is communicated.",
      ],
    },
  },

  student_tacit_renewal: {
    nl: {
      title: "Stilzwijgende verlenging van de studentenovereenkomst",
      paragraphs: [
        "Dit beding wordt in een Brusselse overeenkomst niet aangeboden: artikel 256 van de Brusselse Huisvestingscode regelt de duur van de studentenovereenkomst en begrenst die op twaalf maanden. Het staat hier uitsluitend zodat elk beding in elke taal een ingang heeft.",
      ],
    },
    fr: {
      title: "Reconduction tacite du bail étudiant",
      paragraphs: [
        "Cette stipulation n'est pas proposée dans un bail bruxellois: l'article 256 du Code bruxellois du Logement règle la durée du bail étudiant et la plafonne à douze mois. Elle ne figure ici que pour que chaque stipulation dispose d'une entrée dans chaque langue.",
      ],
    },
    de: {
      title: "Stillschweigende Verlängerung des Studentenvertrags",
      paragraphs: [
        "Diese Bestimmung wird in einem Brüsseler Vertrag nicht angeboten: Artikel 256 des Brüsseler Wohngesetzbuchs regelt die Dauer des Studentenvertrags und begrenzt sie auf zwölf Monate. Sie steht hier ausschliesslich, damit jede Bestimmung in jeder Sprache einen Eintrag hat.",
      ],
    },
    en: {
      title: "Tacit renewal of the student lease",
      paragraphs: [
        "This stipulation is not offered on a Brussels lease: article 256 of the Brussels Housing Code governs the term of a student lease and caps it at twelve months. It appears here solely so that every stipulation has an entry in every language.",
      ],
    },
  },

  student_separate_charges: {
    nl: {
      title: "Lasten los van de huurprijs",
      paragraphs: [
        "Dit beding wordt in een Brusselse overeenkomst niet aangeboden: artikel 218 van de Brusselse Huisvestingscode vraagt reeds de lijst van de lasten, hun bedrag, de berekeningsgrondslag en de berekeningswijze in de overeenkomst zelf. Het staat hier uitsluitend zodat elk beding in elke taal een ingang heeft.",
      ],
    },
    fr: {
      title: "Charges distinctes du loyer",
      paragraphs: [
        "Cette stipulation n'est pas proposée dans un bail bruxellois: l'article 218 du Code bruxellois du Logement exige déjà la liste des charges, leur montant, la base de calcul et le mode de calcul dans le bail lui-même. Elle ne figure ici que pour que chaque stipulation dispose d'une entrée dans chaque langue.",
      ],
    },
    de: {
      title: "Von der Miete getrennte Lasten",
      paragraphs: [
        "Diese Bestimmung wird in einem Brüsseler Vertrag nicht angeboten: Artikel 218 des Brüsseler Wohngesetzbuchs verlangt bereits die Liste der Lasten, ihren Betrag, die Berechnungsgrundlage und die Berechnungsweise im Vertrag selbst. Sie steht hier ausschliesslich, damit jede Bestimmung in jeder Sprache einen Eintrag hat.",
      ],
    },
    en: {
      title: "Charges kept apart from the rent",
      paragraphs: [
        "This stipulation is not offered on a Brussels lease: article 218 of the Brussels Housing Code already requires the list of charges, their amount, the calculation basis and the method of calculation in the lease itself. It appears here solely so that every stipulation has an entry in every language.",
      ],
    },
  },
};
