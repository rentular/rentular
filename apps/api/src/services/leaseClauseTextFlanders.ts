/**
 * The optional clause wording for a Flemish lease, in four languages.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * It holds Flemish wording only, drafted against the Vlaams Woninghuurdecreet
 * of 9 November 2018, and nothing in it is written to be reused for another
 * region. The other two regions have their own statutes and their own modules.
 *
 * The wording is a draft. The owner approves it per language before any
 * generated lease reaches a real tenant.
 *
 * `{expert}` is replaced with the appointed expert's name by `clauseText`.
 *
 * The three void-only entries (`landlord_year_one_exit`,
 * `student_tacit_renewal`, `student_separate_charges`) exist so that every
 * clause id has an entry in every language. They are never printed:
 * `selectPrintableClauses` refuses them before any text is looked up.
 */

import type { RegionClauseText } from "./leaseClauseText";

export const FLANDERS_CLAUSE_TEXT: RegionClauseText = {
  pets_banned: {
    nl: {
      title: "Huisdieren",
      paragraphs: [
        "De huurder houdt geen huisdieren in het gehuurde goed.",
        "Voor elk dier dat de huurder tijdelijk in het goed wil onderbrengen, vraagt hij vooraf de schriftelijke toestemming van de verhuurder.",
      ],
    },
    fr: {
      title: "Animaux",
      paragraphs: [
        "Le preneur ne détient pas d'animaux dans le bien loué.",
        "Pour tout animal que le preneur souhaite héberger temporairement dans le bien, il demande au préalable l'accord écrit du bailleur.",
      ],
    },
    de: {
      title: "Haustiere",
      paragraphs: [
        "Der Mieter hält keine Haustiere in der Mietsache.",
        "Für jedes Tier, das der Mieter vorübergehend in der Mietsache unterbringen möchte, holt er vorab die schriftliche Zustimmung des Vermieters ein.",
      ],
    },
    en: {
      title: "Pets",
      paragraphs: [
        "The tenant keeps no pets in the let property.",
        "For any animal the tenant wishes to house there temporarily, the tenant asks the landlord for written consent beforehand.",
      ],
    },
  },

  pets_conditional: {
    nl: {
      title: "Huisdieren zonder overlast of schade",
      paragraphs: [
        "De huurder mag huisdieren houden in het gehuurde goed zolang zij geen overlast veroorzaken voor de verhuurder, de buren of de andere bewoners, en zolang zij geen schade toebrengen aan het goed.",
        "De partijen kunnen het aantal of de soort van de dieren beperken wanneer de aard van het goed dat redelijkerwijs vereist. Die beperking staat uitdrukkelijk in de overeenkomst.",
        "De huurder blijft aansprakelijk voor de schade die zijn dieren veroorzaken, boven op de normale slijtage.",
      ],
    },
    fr: {
      title: "Animaux sans nuisance ni dégâts",
      paragraphs: [
        "Le preneur peut détenir des animaux dans le bien loué tant qu'ils ne causent aucune nuisance au bailleur, aux voisins ou aux autres occupants, et tant qu'ils n'endommagent pas le bien.",
        "Les parties peuvent limiter le nombre ou l'espèce des animaux lorsque la nature du bien le justifie raisonnablement. Cette limitation figure expressément dans le bail.",
        "Le preneur reste responsable des dégâts causés par ses animaux, au delà de l'usure normale.",
      ],
    },
    de: {
      title: "Haustiere ohne Belästigung oder Schäden",
      paragraphs: [
        "Der Mieter darf Haustiere in der Mietsache halten, solange sie dem Vermieter, den Nachbarn oder den übrigen Bewohnern keine Belästigung verursachen und solange sie die Mietsache nicht beschädigen.",
        "Die Parteien können die Zahl oder die Art der Tiere begrenzen, wenn die Beschaffenheit der Mietsache dies vernünftigerweise verlangt. Diese Begrenzung steht ausdrücklich im Vertrag.",
        "Der Mieter haftet weiterhin für Schäden, die seine Tiere verursachen, über die normale Abnutzung hinaus.",
      ],
    },
    en: {
      title: "Pets that cause no nuisance or damage",
      paragraphs: [
        "The tenant may keep pets in the let property as long as they cause no nuisance to the landlord, the neighbours or the other occupants, and as long as they do not damage the property.",
        "The parties may limit the number or the species of animals where the nature of the property reasonably calls for it. Any such limit is stated expressly in the lease.",
        "The tenant remains liable for damage caused by their animals, over and above normal wear.",
      ],
    },
  },

  tenant_year_one_no_indemnity: {
    nl: {
      title: "Opzegging door de huurder in het eerste jaar zonder vergoeding",
      paragraphs: [
        "De huurder kan de huurovereenkomst op elk ogenblik beëindigen met een opzeggingstermijn van drie maanden.",
        "De verhuurder ziet af van de opzeggingsvergoeding die hij op grond van het Vlaams Woninghuurdecreet kan vorderen wanneer de huurder opzegt in het eerste jaar van de overeenkomst.",
        "De opzeggingstermijn van drie maanden blijft onverkort gelden. De afstand geldt alleen voor de vergoeding en alleen voor het eerste jaar.",
      ],
    },
    fr: {
      title: "Congé du preneur la première année sans indemnité",
      paragraphs: [
        "Le preneur peut mettre fin au bail à tout moment moyennant un préavis de trois mois.",
        "Le bailleur renonce à l'indemnité de congé qu'il peut réclamer en vertu du décret flamand sur le bail d'habitation lorsque le preneur donne congé durant la première année du bail.",
        "Le préavis de trois mois reste intégralement d'application. La renonciation porte sur la seule indemnité et sur la seule première année.",
      ],
    },
    de: {
      title: "Kündigung durch den Mieter im ersten Jahr ohne Entschädigung",
      paragraphs: [
        "Der Mieter kann den Mietvertrag jederzeit mit einer Kündigungsfrist von drei Monaten beenden.",
        "Der Vermieter verzichtet auf die Kündigungsentschädigung, die er nach dem flämischen Wohnmietdekret verlangen kann, wenn der Mieter im ersten Vertragsjahr kündigt.",
        "Die Kündigungsfrist von drei Monaten gilt unverändert fort. Der Verzicht betrifft nur die Entschädigung und nur das erste Jahr.",
      ],
    },
    en: {
      title: "Notice by the tenant in the first year without an indemnity",
      paragraphs: [
        "The tenant may end the lease at any time on three months' notice.",
        "The landlord waives the termination indemnity claimable under the Flemish Residential Lease Decree where the tenant gives notice during the first year of the lease.",
        "The three months' notice period continues to apply in full. The waiver covers the indemnity alone and the first year alone.",
      ],
    },
  },

  landlord_year_one_exit: {
    nl: {
      title: "Beëindiging door de verhuurder in het eerste jaar",
      paragraphs: [
        "Deze clausule is op een Vlaamse woninghuurovereenkomst nietig: de opzeggingsgronden van de verhuurder vormen een gesloten lijst. Zij wordt nooit afgedrukt en bestaat alleen zodat elke clausule een ingang heeft in elke taal.",
      ],
    },
    fr: {
      title: "Congé du bailleur la première année",
      paragraphs: [
        "Cette clause est nulle dans un bail d'habitation flamand: les motifs de congé du bailleur forment une liste fermée. Elle n'est jamais imprimée et n'existe que pour que chaque clause dispose d'une entrée dans chaque langue.",
      ],
    },
    de: {
      title: "Kündigung durch den Vermieter im ersten Jahr",
      paragraphs: [
        "Diese Klausel ist in einem flämischen Wohnmietvertrag nichtig: die Kündigungsgründe des Vermieters bilden eine abschliessende Liste. Sie wird nie gedruckt und besteht nur, damit jede Klausel in jeder Sprache einen Eintrag hat.",
      ],
    },
    en: {
      title: "Termination by the landlord in the first year",
      paragraphs: [
        "This clause is void in a Flemish residential lease: the landlord's grounds for termination are a closed list. It is never printed and exists only so that every clause has an entry in every language.",
      ],
    },
  },

  inventory_fixed_expert: {
    nl: {
      title: "Eén deskundige voor beide plaatsbeschrijvingen",
      paragraphs: [
        "De partijen duiden {expert} gezamenlijk aan om zowel de intredende als de uittredende plaatsbeschrijving op te maken. {expert} treedt op voor beide partijen samen en niet voor één van hen.",
        "De erelonen en kosten van beide plaatsbeschrijvingen worden door de verhuurder en de huurder gedragen, elk voor gelijke delen, overeenkomstig artikel 9 van het Vlaams Woninghuurdecreet, dat de plaatsbeschrijving op tegenspraak en voor gezamenlijke rekening voorschrijft.",
        "De intredende plaatsbeschrijving wordt opgemaakt voordat de huurder het goed betrekt, of uiterlijk binnen de eerste maand van de bewoning.",
        "Is {expert} niet meer beschikbaar of zijn de activiteiten stopgezet op het ogenblik dat een plaatsbeschrijving moet worden opgemaakt, dan duiden de partijen binnen veertien dagen samen een andere deskundige aan. Bereiken zij geen akkoord, dan verzoekt de meest gerede partij de vrederechter om een deskundige aan te stellen; voor de intredende plaatsbeschrijving gebeurt dat voordat de termijn van één maand verstrijkt.",
        "De vaststelling van {expert} bindt de partijen. Zij kan door de rechter opzij worden gezet wegens een kennelijke vergissing of wegens een onbillijke beoordeling.",
      ],
    },
    fr: {
      title: "Un seul expert pour les deux états des lieux",
      paragraphs: [
        "Les parties désignent conjointement {expert} pour établir tant l'état des lieux d'entrée que celui de sortie. {expert} intervient pour les deux parties ensemble et non pour l'une d'elles.",
        "Les honoraires et les frais des deux états des lieux sont supportés par le bailleur et le preneur, chacun pour parts égales, conformément à l'article 9 du décret flamand sur le bail d'habitation, qui impose un état des lieux contradictoire et à frais communs.",
        "L'état des lieux d'entrée est établi avant que le preneur n'occupe le bien, ou au plus tard dans le premier mois de l'occupation.",
        "Si {expert} est indisponible ou a cessé ses activités au moment où un état des lieux doit être établi, les parties désignent ensemble un autre expert dans les quatorze jours. À défaut d'accord, la partie la plus diligente demande au juge de paix de désigner un expert; pour l'état des lieux d'entrée, cette demande est introduite avant l'expiration du délai d'un mois.",
        "Le constat de {expert} lie les parties. Il peut être écarté par le juge en cas d'erreur manifeste ou d'appréciation inéquitable.",
      ],
    },
    de: {
      title: "Ein Sachverständiger für beide Zustandsberichte",
      paragraphs: [
        "Die Parteien bestellen gemeinsam {expert}, um sowohl den Einzugs- als auch den Auszugszustandsbericht zu erstellen. {expert} wird für beide Parteien gemeinsam tätig und nicht für eine von ihnen.",
        "Die Honorare und Kosten beider Zustandsberichte tragen der Vermieter und der Mieter zu gleichen Teilen, gemäss Artikel 9 des flämischen Wohnmietdekrets, das einen im Beisein beider Parteien und auf gemeinsame Rechnung erstellten Bericht vorschreibt.",
        "Der Einzugszustandsbericht wird erstellt, bevor der Mieter die Mietsache bezieht, spätestens jedoch im ersten Monat der Nutzung.",
        "Ist {expert} nicht mehr verfügbar oder hat die Tätigkeit eingestellt, wenn ein Zustandsbericht zu erstellen ist, so bestellen die Parteien binnen vierzehn Tagen gemeinsam einen anderen Sachverständigen. Kommt keine Einigung zustande, so beantragt die zuerst handelnde Partei beim Friedensrichter die Bestellung eines Sachverständigen; für den Einzugszustandsbericht geschieht dies vor Ablauf der Frist von einem Monat.",
        "Die Feststellung von {expert} bindet die Parteien. Sie kann vom Gericht wegen eines offensichtlichen Irrtums oder wegen einer unbilligen Beurteilung beiseitegelassen werden.",
      ],
    },
    en: {
      title: "One expert for both inventories",
      paragraphs: [
        "The parties jointly appoint {expert} to draw up both the entry inventory and the exit inventory. {expert} acts for both parties together and not for either of them.",
        "The fees and costs of both inventories are borne by the landlord and the tenant in equal shares, in line with article 9 of the Flemish Residential Lease Decree, which requires the inventory to be drawn up in both parties' presence and at joint cost.",
        "The entry inventory is drawn up before the tenant moves in, or at the latest within the first month of occupation.",
        "Where {expert} is no longer available or has ceased trading when an inventory falls due, the parties jointly appoint another expert within fourteen days. Failing agreement, the more diligent party asks the justice of the peace to appoint one; for the entry inventory that application is made before the one month deadline expires.",
        "The finding of {expert} binds the parties. A court may set it aside for a manifest error or for an unfair appraisal.",
      ],
    },
  },

  subletting_banned: {
    nl: {
      title: "Onderhuur en overdracht",
      paragraphs: [
        "De huurder verhuurt het goed niet geheel of gedeeltelijk onder en draagt zijn huurrechten niet over zonder de voorafgaande schriftelijke toestemming van de verhuurder.",
        "Gaat het om een studentenhuurovereenkomst, dan geldt artikel 59 van het Vlaams Woninghuurdecreet: onderhuur is verboden, maar de verhuurder mag zijn toestemming niet weigeren wanneer de huurder in het kader van een uitwisselingsprogramma of een stage tijdelijk elders verblijft en het goed voor die periode onderverhuurt aan een andere student.",
      ],
    },
    fr: {
      title: "Sous-location et cession",
      paragraphs: [
        "Le preneur ne sous-loue pas le bien en tout ou en partie et ne cède pas son bail sans l'accord écrit préalable du bailleur.",
        "S'il s'agit d'un bail étudiant, l'article 59 du décret flamand sur le bail d'habitation s'applique: la sous-location est interdite, mais le bailleur ne peut refuser son accord lorsque le preneur séjourne temporairement ailleurs dans le cadre d'un programme d'échange ou d'un stage et sous-loue le bien pour cette période à un autre étudiant.",
      ],
    },
    de: {
      title: "Untervermietung und Übertragung",
      paragraphs: [
        "Der Mieter vermietet die Mietsache weder ganz noch teilweise unter und überträgt seine Mietrechte nicht ohne die vorherige schriftliche Zustimmung des Vermieters.",
        "Handelt es sich um einen Studentenmietvertrag, so gilt Artikel 59 des flämischen Wohnmietdekrets: die Untervermietung ist untersagt, der Vermieter darf seine Zustimmung jedoch nicht verweigern, wenn der Mieter sich im Rahmen eines Austauschprogramms oder eines Praktikums vorübergehend anderswo aufhält und die Mietsache für diesen Zeitraum an einen anderen Studenten untervermietet.",
      ],
    },
    en: {
      title: "Subletting and assignment",
      paragraphs: [
        "The tenant does not sublet the property in whole or in part and does not assign the lease without the landlord's prior written consent.",
        "On a student lease, article 59 of the Flemish Residential Lease Decree applies: subletting is prohibited, but the landlord may not withhold consent where the tenant is staying elsewhere for a time on an exchange programme or an internship and sublets the property for that period to another student.",
      ],
    },
  },

  tenant_insurance: {
    nl: {
      title: "Verzekering tegen brand- en waterschade",
      paragraphs: [
        "De huurder sluit een verzekering die zijn huurdersaansprakelijkheid voor brand- en waterschade dekt, en houdt die in stand voor de hele duur van de overeenkomst.",
        "De huurder bezorgt de verhuurder bij de intrede en daarna minstens één keer per jaar een bewijs van de lopende dekking en van de betaling van de premie.",
      ],
    },
    fr: {
      title: "Assurance contre l'incendie et les dégâts des eaux",
      paragraphs: [
        "Le preneur souscrit une assurance couvrant sa responsabilité locative pour l'incendie et les dégâts des eaux, et la maintient pendant toute la durée du bail.",
        "Le preneur remet au bailleur, à l'entrée puis au moins une fois par an, la preuve de la couverture en cours et du paiement de la prime.",
      ],
    },
    de: {
      title: "Versicherung gegen Brand- und Wasserschäden",
      paragraphs: [
        "Der Mieter schliesst eine Versicherung ab, die seine Mieterhaftung für Brand- und Wasserschäden deckt, und hält sie während der gesamten Vertragsdauer aufrecht.",
        "Der Mieter legt dem Vermieter beim Einzug und danach mindestens einmal jährlich einen Nachweis über den laufenden Versicherungsschutz und die Prämienzahlung vor.",
      ],
    },
    en: {
      title: "Insurance against fire and water damage",
      paragraphs: [
        "The tenant takes out insurance covering their tenant's liability for fire and water damage, and keeps it in force for the whole term of the lease.",
        "The tenant gives the landlord proof of the cover in force and of payment of the premium on moving in, and at least once a year thereafter.",
      ],
    },
  },

  smoking_banned: {
    nl: {
      title: "Roken",
      paragraphs: [
        "Er wordt niet gerookt in het gehuurde goed, noch in de gemeenschappelijke delen van het gebouw.",
        "Rookschade aan muren, plafonds, vloeren en bekleding geldt niet als normale slijtage.",
      ],
    },
    fr: {
      title: "Interdiction de fumer",
      paragraphs: [
        "Il n'est pas fumé dans le bien loué ni dans les parties communes de l'immeuble.",
        "Les dégâts dus à la fumée sur les murs, les plafonds, les sols et les revêtements ne constituent pas une usure normale.",
      ],
    },
    de: {
      title: "Rauchen",
      paragraphs: [
        "In der Mietsache und in den gemeinschaftlichen Teilen des Gebäudes wird nicht geraucht.",
        "Rauchschäden an Wänden, Decken, Böden und Belägen gelten nicht als normale Abnutzung.",
      ],
    },
    en: {
      title: "Smoking",
      paragraphs: [
        "There is no smoking in the let property or in the common parts of the building.",
        "Smoke damage to walls, ceilings, floors and coverings does not count as normal wear.",
      ],
    },
  },

  garden_maintenance: {
    nl: {
      title: "Tuin en kleine herstellingen",
      paragraphs: [
        "De huurder onderhoudt de tuin zoals een zorgvuldig huurder dat doet: hij maait het gras, snoeit de hagen en houdt de paden en de afvoeren vrij. Het snoeien van hoogstammige bomen en het vervangen van beplanting blijven ten laste van de verhuurder.",
        "De kleine herstellingen zijn ten laste van de huurder en de overige herstellingen ten laste van de verhuurder, volgens de artikelen 25 tot 28 van het Vlaams Woninghuurdecreet en de lijst van kleine herstellingen die de Vlaamse Regering vaststelt. Voor een studentenhuurovereenkomst geldt de afzonderlijke lijst waarin artikel 58 voorziet.",
      ],
    },
    fr: {
      title: "Jardin et petites réparations",
      paragraphs: [
        "Le preneur entretient le jardin en preneur soigneux: il tond la pelouse, taille les haies et dégage les allées et les évacuations. L'élagage des arbres de haute tige et le remplacement des plantations restent à charge du bailleur.",
        "Les petites réparations sont à charge du preneur et les autres réparations à charge du bailleur, selon les articles 25 à 28 du décret flamand sur le bail d'habitation et la liste des petites réparations arrêtée par le Gouvernement flamand. Pour un bail étudiant, la liste distincte prévue à l'article 58 s'applique.",
      ],
    },
    de: {
      title: "Garten und kleine Reparaturen",
      paragraphs: [
        "Der Mieter pflegt den Garten wie ein sorgfältiger Mieter: er mäht den Rasen, schneidet die Hecken und hält die Wege und die Abläufe frei. Der Schnitt hochstämmiger Bäume und der Ersatz von Bepflanzung bleiben zulasten des Vermieters.",
        "Die kleinen Reparaturen gehen zulasten des Mieters und die übrigen Reparaturen zulasten des Vermieters, nach den Artikeln 25 bis 28 des flämischen Wohnmietdekrets und der von der Flämischen Regierung festgelegten Liste der kleinen Reparaturen. Für einen Studentenmietvertrag gilt die gesonderte Liste nach Artikel 58.",
      ],
    },
    en: {
      title: "Garden and small repairs",
      paragraphs: [
        "The tenant keeps the garden as a careful tenant does: mowing the grass, trimming the hedges and keeping the paths and the drains clear. Pruning tall trees and replacing planting remain the landlord's charge.",
        "The small repairs are the tenant's charge and the remaining repairs the landlord's, under articles 25 to 28 of the Flemish Residential Lease Decree and the list of small repairs set by the Flemish Government. On a student lease the separate list provided for by article 58 applies.",
      ],
    },
  },

  inventory_deadline: {
    nl: {
      title: "Termijn voor de intredende plaatsbeschrijving",
      paragraphs: [
        "De partijen maken de intredende plaatsbeschrijving op voordat de huurder het goed betrekt, of uiterlijk binnen de eerste maand van de bewoning. Zij spreken daartoe binnen veertien dagen na de ondertekening een datum af.",
        "De termijn van één maand uit artikel 9 van het Vlaams Woninghuurdecreet kan door deze clausule niet worden verlengd.",
      ],
    },
    fr: {
      title: "Délai pour l'état des lieux d'entrée",
      paragraphs: [
        "Les parties établissent l'état des lieux d'entrée avant que le preneur n'occupe le bien, ou au plus tard dans le premier mois de l'occupation. Elles conviennent d'une date dans les quatorze jours de la signature.",
        "Le délai d'un mois prévu à l'article 9 du décret flamand sur le bail d'habitation ne peut être prolongé par la présente clause.",
      ],
    },
    de: {
      title: "Frist für den Einzugszustandsbericht",
      paragraphs: [
        "Die Parteien erstellen den Einzugszustandsbericht, bevor der Mieter die Mietsache bezieht, spätestens jedoch im ersten Monat der Nutzung. Sie vereinbaren dafür binnen vierzehn Tagen nach der Unterzeichnung einen Termin.",
        "Die Frist von einem Monat nach Artikel 9 des flämischen Wohnmietdekrets kann durch diese Klausel nicht verlängert werden.",
      ],
    },
    en: {
      title: "Deadline for the entry inventory",
      paragraphs: [
        "The parties draw up the entry inventory before the tenant moves in, or at the latest within the first month of occupation. They agree a date within fourteen days of signing.",
        "The one month deadline in article 9 of the Flemish Residential Lease Decree cannot be extended by this clause.",
      ],
    },
  },

  tenant_works: {
    nl: {
      title: "Werken en verbouwingen door de huurder",
      paragraphs: [
        "De huurder voert geen werken uit die de structuur, de indeling of de nutsvoorzieningen van het goed wijzigen zonder de voorafgaande schriftelijke toestemming van de verhuurder. Gewone onderhouds- en herstellingswerken die op de huurder rusten, vereisen geen toestemming.",
        "Bij het einde van de overeenkomst kan de verhuurder het herstel in de oorspronkelijke staat vragen, of de werken behouden zonder vergoeding, tenzij de partijen bij het verlenen van de toestemming iets anders zijn overeengekomen.",
      ],
    },
    fr: {
      title: "Travaux et transformations par le preneur",
      paragraphs: [
        "Le preneur n'exécute aucun travail modifiant la structure, la distribution ou les installations techniques du bien sans l'accord écrit préalable du bailleur. Les travaux ordinaires d'entretien et de réparation qui lui incombent ne requièrent pas d'accord.",
        "À la fin du bail, le bailleur peut exiger la remise dans l'état d'origine ou conserver les travaux sans indemnité, sauf si les parties en ont convenu autrement lors de l'octroi de l'accord.",
      ],
    },
    de: {
      title: "Arbeiten und Umbauten durch den Mieter",
      paragraphs: [
        "Der Mieter führt keine Arbeiten aus, die die Struktur, die Aufteilung oder die technischen Anlagen der Mietsache verändern, ohne die vorherige schriftliche Zustimmung des Vermieters. Gewöhnliche Instandhaltungs- und Reparaturarbeiten, die ihm obliegen, bedürfen keiner Zustimmung.",
        "Bei Vertragsende kann der Vermieter die Wiederherstellung des ursprünglichen Zustands verlangen oder die Arbeiten ohne Entschädigung behalten, sofern die Parteien bei der Erteilung der Zustimmung nichts anderes vereinbart haben.",
      ],
    },
    en: {
      title: "Works and alterations by the tenant",
      paragraphs: [
        "The tenant carries out no works altering the structure, the layout or the technical installations of the property without the landlord's prior written consent. Ordinary maintenance and repair work that falls to the tenant needs no consent.",
        "At the end of the lease the landlord may require reinstatement to the original condition, or keep the works without paying for them, unless the parties agreed otherwise when consent was given.",
      ],
    },
  },

  house_rules: {
    nl: {
      title: "Huishoudelijk reglement en mede-eigendom",
      paragraphs: [
        "De huurder leeft het huishoudelijk reglement van het gebouw na, evenals de beslissingen van de algemene vergadering van de mede-eigendom die het gebruik van het goed en van de gemeenschappelijke delen betreffen.",
        "De verhuurder bezorgt de huurder bij de ondertekening een kopie van het reglement en deelt latere wijzigingen mee.",
      ],
    },
    fr: {
      title: "Règlement d'ordre intérieur et copropriété",
      paragraphs: [
        "Le preneur respecte le règlement d'ordre intérieur de l'immeuble ainsi que les décisions de l'assemblée générale de la copropriété qui portent sur l'usage du bien et des parties communes.",
        "Le bailleur remet au preneur une copie du règlement lors de la signature et lui communique les modifications ultérieures.",
      ],
    },
    de: {
      title: "Hausordnung und Eigentümergemeinschaft",
      paragraphs: [
        "Der Mieter beachtet die Hausordnung des Gebäudes sowie die Beschlüsse der Eigentümerversammlung, die die Nutzung der Mietsache und der gemeinschaftlichen Teile betreffen.",
        "Der Vermieter übergibt dem Mieter bei der Unterzeichnung eine Abschrift der Hausordnung und teilt ihm spätere Änderungen mit.",
      ],
    },
    en: {
      title: "House rules and co-ownership",
      paragraphs: [
        "The tenant complies with the building's house rules and with the decisions of the co-ownership's general meeting that bear on the use of the property and of the common parts.",
        "The landlord gives the tenant a copy of the rules on signing and passes on any later changes.",
      ],
    },
  },

  student_tacit_renewal: {
    nl: {
      title: "Stilzwijgende verlenging van de studentenhuurovereenkomst",
      paragraphs: [
        "Deze clausule wordt op een Vlaamse studentenhuurovereenkomst voor niet geschreven gehouden (artikel 63 van het Vlaams Woninghuurdecreet). Zij wordt nooit afgedrukt en bestaat alleen zodat elke clausule een ingang heeft in elke taal.",
      ],
    },
    fr: {
      title: "Reconduction tacite du bail étudiant",
      paragraphs: [
        "Cette clause est réputée non écrite dans un bail étudiant flamand (article 63 du décret flamand sur le bail d'habitation). Elle n'est jamais imprimée et n'existe que pour que chaque clause dispose d'une entrée dans chaque langue.",
      ],
    },
    de: {
      title: "Stillschweigende Verlängerung des Studentenmietvertrags",
      paragraphs: [
        "Diese Klausel gilt in einem flämischen Studentenmietvertrag als nicht geschrieben (Artikel 63 des flämischen Wohnmietdekrets). Sie wird nie gedruckt und besteht nur, damit jede Klausel in jeder Sprache einen Eintrag hat.",
      ],
    },
    en: {
      title: "Tacit renewal of the student lease",
      paragraphs: [
        "This clause is held not to have been written in a Flemish student lease (article 63 of the Flemish Residential Lease Decree). It is never printed and exists only so that every clause has an entry in every language.",
      ],
    },
  },

  student_separate_charges: {
    nl: {
      title: "Kosten apart van de huurprijs",
      paragraphs: [
        "Deze clausule is op een Vlaamse studentenhuurovereenkomst nietig: artikel 60 van het Vlaams Woninghuurdecreet vereist een all-in huurprijs. Zij wordt nooit afgedrukt en bestaat alleen zodat elke clausule een ingang heeft in elke taal.",
      ],
    },
    fr: {
      title: "Charges facturées séparément du loyer",
      paragraphs: [
        "Cette clause est nulle dans un bail étudiant flamand: l'article 60 du décret flamand sur le bail d'habitation impose un loyer tout compris. Elle n'est jamais imprimée et n'existe que pour que chaque clause dispose d'une entrée dans chaque langue.",
      ],
    },
    de: {
      title: "Getrennt abgerechnete Kosten",
      paragraphs: [
        "Diese Klausel ist in einem flämischen Studentenmietvertrag nichtig: Artikel 60 des flämischen Wohnmietdekrets verlangt eine Pauschalmiete, die alles umfasst. Sie wird nie gedruckt und besteht nur, damit jede Klausel in jeder Sprache einen Eintrag hat.",
      ],
    },
    en: {
      title: "Charges billed separately from the rent",
      paragraphs: [
        "This clause is void in a Flemish student lease: article 60 of the Flemish Residential Lease Decree requires an all-in rent. It is never printed and exists only so that every clause has an entry in every language.",
      ],
    },
  },
};
