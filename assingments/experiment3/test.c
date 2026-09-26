/*
    MUNICIPAL AIR QUALITY INDEX (AQI)
    & INDUSTRIAL EMISSION AUDITOR

    MODERN C COMPATIBLE VERSION (Removed conio.h and color functions)

    Main files created by the program:
        STATIONS.DAT     -> station master records
        AQI_DATA.DAT     -> air-quality readings/history
        INDUSTRY.DAT     -> industrial-unit master records
        AUDIT.DAT        -> industrial audit history
*/

#include <stdio.h>
#include <string.h>
#include <stdlib.h>

#define MAX_STATIONS 50
#define MAX_INDUSTRIES 50
#define OFFICIAL_PASSWORD "AIR2026"

#define STATION_FILE "STATIONS.DAT"
#define AQI_FILE "AQI_DATA.DAT"
#define INDUSTRY_FILE "INDUSTRY.DAT"
#define AUDIT_FILE "AUDIT.DAT"

char pollutantNames[8][12] = {
    "PM10", "PM2.5", "NO2", "O3",
    "CO", "SO2", "NH3", "Pb"
};

/* ------------------------------------------------------------------
   DATA STRUCTURES
   ------------------------------------------------------------------ */

typedef struct
{
    long stationID;
    char stationName[40];
    char builtBy[40];
    char location[60];
    char city[30];
    char installDate[12];
    char warrantyExpiry[12];
    int active;
} AirStation;

typedef struct
{
    long stationID;
    char date[12];

    /* CPCB AQI pollutants */
    float pm10;
    float pm25;
    float no2;
    float o3;
    float co;
    float so2;
    float nh3;
    float pb;

    /* Supplementary environmental monitoring */
    float co2;
    float voc;
    float formaldehyde;

    int dataHours;
    int subIndex[8];
    int aqi;
    char responsible[12];
} AQIRecord;

typedef struct
{
    long industryID;
    char industryName[40];
    char zone[40];

    /* Official-configured project/demo emission limits */
    float limitPM10;
    float limitPM25;
    float limitSO2;
    float limitNO2;
    float limitCO;

    float penaltyRate;
} IndustryUnit;

typedef struct
{
    long industryID;
    char date[12];

    float pm10;
    float pm25;
    float so2;
    float no2;
    float co;

    int violation;
    float totalExcess;
    float simulatedPenalty;
} AuditRecord;

/* ------------------------------------------------------------------
   BASIC UI HELPERS
   ------------------------------------------------------------------ */

void titleScreen()
{
    printf("\n\n===============================================================\n");
    printf("       MUNICIPAL AQI & INDUSTRIAL EMISSION AUDITOR\n");
    printf("===============================================================\n\n");
}

void clearInput()
{
    int ch;
    while ((ch = getchar()) != '\n' && ch != EOF)
    {
    }
}

void pauseScreen()
{
    printf("\nPress Enter to continue...");
    clearInput();
}

void printLine()
{
    printf("----------------------------------------------------------------\n");
}

void readLimitedString(char *str, int size)
{
    char temp[100];
    /* Using space before % allows skipping leading whitespace safely */
    scanf(" %99[^\n]", temp);
    clearInput();

    strncpy(str, temp, size - 1);
    str[size - 1] = '\0';
}

float readFloat()
{
    float value;
    scanf("%f", &value);
    clearInput();
    return value;
}

long readLong()
{
    long value;
    scanf("%ld", &value);
    clearInput();
    return value;
}

int readInt()
{
    int value;
    scanf("%d", &value);
    clearInput();
    return value;
}

/* ------------------------------------------------------------------
   AQI BREAKPOINT ENGINE
   ------------------------------------------------------------------ */

float concentrationLow[8][5] =
{
    {0.0, 51.0, 101.0, 251.0, 351.0},
    {0.0, 31.0, 61.0, 91.0, 121.0},
    {0.0, 41.0, 81.0, 181.0, 281.0},
    {0.0, 51.0, 101.0, 169.0, 209.0},
    {0.0, 1.1, 2.1, 10.1, 17.1},
    {0.0, 41.0, 81.0, 381.0, 801.0},
    {0.0, 201.0, 401.0, 801.0, 1201.0},
    {0.0, 0.6, 1.1, 2.1, 3.1}
};

float concentrationHigh[8][5] =
{
    {50.0, 100.0, 250.0, 350.0, 430.0},
    {30.0, 60.0, 90.0, 120.0, 250.0},
    {40.0, 80.0, 180.0, 280.0, 400.0},
    {50.0, 100.0, 168.0, 208.0, 748.0},
    {1.0, 2.0, 10.0, 17.0, 34.0},
    {40.0, 80.0, 380.0, 800.0, 1600.0},
    {200.0, 400.0, 800.0, 1200.0, 1800.0},
    {0.5, 1.0, 2.0, 3.0, 3.5}
};

int aqiLow[5] = {0, 51, 101, 201, 301};
int aqiHigh[5] = {50, 100, 200, 300, 400};

float severeStart[8] =
{
    430.0, 250.0, 400.0, 748.0,
    34.0, 1600.0, 1800.0, 3.5
};

float pollutantValue(AQIRecord *r, int index)
{
    switch (index)
    {
        case 0: return r->pm10;
        case 1: return r->pm25;
        case 2: return r->no2;
        case 3: return r->o3;
        case 4: return r->co;
        case 5: return r->so2;
        case 6: return r->nh3;
        case 7: return r->pb;
    }
    return -1.0;
}

int subIndexForPollutant(int pollutant, float concentration)
{
    int i;
    float result;

    if (concentration < 0)
        return -1;

    for (i = 0; i < 5; i++)
    {
        if (concentration >= concentrationLow[pollutant][i] &&
            concentration <= concentrationHigh[pollutant][i])
        {
            result = ((float)(aqiHigh[i] - aqiLow[i]) /
                     (concentrationHigh[pollutant][i] - concentrationLow[pollutant][i])) *
                     (concentration - concentrationLow[pollutant][i]) + aqiLow[i];
            return (int)(result + 0.5);
        }
    }

    if (concentration > severeStart[pollutant])
        return 500;

    if (concentration == severeStart[pollutant])
        return 400;

    return -1;
}

char *aqiCategory(int aqi)
{
    if (aqi < 0) return "Insufficient";
    if (aqi <= 50) return "Good";
    if (aqi <= 100) return "Satisfactory";
    if (aqi <= 200) return "Moderate";
    if (aqi <= 300) return "Poor";
    if (aqi <= 400) return "Very Poor";
    return "Severe";
}

void calculateAQI(AQIRecord *r)
{
    int i;
    int count = 0;
    int hasPM = 0;
    int maxIndex = -1;
    int maxAQI = -1;
    float value;

    for (i = 0; i < 8; i++)
    {
        value = pollutantValue(r, i);
        r->subIndex[i] = subIndexForPollutant(i, value);

        if (r->subIndex[i] >= 0)
        {
            count++;
            if (i == 0 || i == 1) hasPM = 1;

            if (r->subIndex[i] > maxAQI)
            {
                maxAQI = r->subIndex[i];
                maxIndex = i;
            }
        }
    }

    if (count < 3 || hasPM == 0 || r->dataHours < 16)
    {
        r->aqi = -1;
        strcpy(r->responsible, "NONE");
    }
    else
    {
        r->aqi = maxAQI;
        strcpy(r->responsible, pollutantNames[maxIndex]);
    }
}

/* ------------------------------------------------------------------
   FILE HELPERS
   ------------------------------------------------------------------ */

int stationExists(long id)
{
    FILE *fp = fopen(STATION_FILE, "rb");
    AirStation s;

    if (fp == NULL) return 0;

    while (fread(&s, sizeof(AirStation), 1, fp) == 1)
    {
        if (s.stationID == id)
        {
            fclose(fp);
            return 1;
        }
    }

    fclose(fp);
    return 0;
}

int industryExists(long id)
{
    FILE *fp = fopen(INDUSTRY_FILE, "rb");
    IndustryUnit u;

    if (fp == NULL) return 0;

    while (fread(&u, sizeof(IndustryUnit), 1, fp) == 1)
    {
        if (u.industryID == id)
        {
            fclose(fp);
            return 1;
        }
    }

    fclose(fp);
    return 0;
}

int getStation(long id, AirStation *result)
{
    FILE *fp = fopen(STATION_FILE, "rb");
    AirStation s;

    if (fp == NULL) return 0;

    while (fread(&s, sizeof(AirStation), 1, fp) == 1)
    {
        if (s.stationID == id)
        {
            *result = s;
            fclose(fp);
            return 1;
        }
    }

    fclose(fp);
    return 0;
}

int getIndustry(long id, IndustryUnit *result)
{
    FILE *fp = fopen(INDUSTRY_FILE, "rb");
    IndustryUnit u;

    if (fp == NULL) return 0;

    while (fread(&u, sizeof(IndustryUnit), 1, fp) == 1)
    {
        if (u.industryID == id)
        {
            *result = u;
            fclose(fp);
            return 1;
        }
    }

    fclose(fp);
    return 0;
}

int getLatestAQI(long stationID, AQIRecord *result)
{
    FILE *fp = fopen(AQI_FILE, "rb");
    AQIRecord r;
    int found = 0;

    if (fp == NULL) return 0;

    while (fread(&r, sizeof(AQIRecord), 1, fp) == 1)
    {
        if (r.stationID == stationID)
        {
            *result = r;
            found = 1;
        }
    }

    fclose(fp);
    return found;
}

/* ------------------------------------------------------------------
   OFFICIAL: STATION MANAGEMENT
   ------------------------------------------------------------------ */

void addStation()
{
    AirStation s;
    FILE *fp;

    titleScreen();
    printf("--- ADD NEW AIR MONITORING STATION ---\n");

    printf("\nStation ID: ");
    s.stationID = readLong();

    if (stationExists(s.stationID))
    {
        printf("\n*** Error: Station ID already exists. ***\n");
        pauseScreen();
        return;
    }

    printf("Station name: ");
    readLimitedString(s.stationName, 40);

    printf("Built / supplied by: ");
    readLimitedString(s.builtBy, 40);

    printf("Location: ");
    readLimitedString(s.location, 60);

    printf("City: ");
    readLimitedString(s.city, 30);

    printf("Installation date (DD-MM-YYYY): ");
    readLimitedString(s.installDate, 12);

    printf("Warranty expiry (DD-MM-YYYY): ");
    readLimitedString(s.warrantyExpiry, 12);

    s.active = 1;
    fp = fopen(STATION_FILE, "ab");

    if (fp == NULL)
    {
        printf("\n*** Error: Could not open station file. ***\n");
        pauseScreen();
        return;
    }

    fwrite(&s, sizeof(AirStation), 1, fp);
    fclose(fp);

    printf("\n>>> Station saved successfully. <<<\n");
    pauseScreen();
}

void viewStationDirectory()
{
    FILE *fp;
    AirStation s;
    AQIRecord r;

    titleScreen();
    printf("--- AIR MONITORING STATION DIRECTORY ---\n");

    printLine();
    printf("%-6s %-20s %-18s %-18s %-7s\n", "ID", "Station", "City", "Warranty", "AQI");
    printLine();

    fp = fopen(STATION_FILE, "rb");

    if (fp == NULL)
    {
        printf("No stations registered yet.\n");
        pauseScreen();
        return;
    }

    while (fread(&s, sizeof(AirStation), 1, fp) == 1)
    {
        printf("%-6ld %-20.20s %-18.18s %-18.18s ",
               s.stationID, s.stationName, s.city, s.warrantyExpiry);

        if (getLatestAQI(s.stationID, &r))
        {
            if (r.aqi < 0)
                printf("%-7s", "N/A");
            else
                printf("%-7d", r.aqi);
        }
        else
        {
            printf("%-7s", "N/A");
        }
        printf("\n");
    }

    fclose(fp);
    printLine();
    pauseScreen();
}

/* ------------------------------------------------------------------
   OFFICIAL: AIR READING ENTRY
   ------------------------------------------------------------------ */

void inputPollutantData(AQIRecord *r)
{
    printf("\nEnter -1 if a pollutant is unavailable.\n");

    printf("\nPM10  (24-hr, ug/m3): "); r->pm10 = readFloat();
    printf("PM2.5 (24-hr, ug/m3): "); r->pm25 = readFloat();
    printf("NO2   (24-hr, ug/m3): "); r->no2 = readFloat();
    printf("O3    (8-hr,  ug/m3): "); r->o3 = readFloat();
    printf("CO    (8-hr,  mg/m3): "); r->co = readFloat();
    printf("SO2   (24-hr, ug/m3): "); r->so2 = readFloat();
    printf("NH3   (24-hr, ug/m3): "); r->nh3 = readFloat();
    printf("Pb    (24-hr, ug/m3): "); r->pb = readFloat();

    printf("\nSupplementary monitoring values\n");
    printf("CO2   (display only, ppm): "); r->co2 = readFloat();
    printf("VOC   (display only, ppm or chosen sensor unit): "); r->voc = readFloat();
    printf("Formaldehyde (display only): "); r->formaldehyde = readFloat();
}

void recordAQIReading()
{
    AQIRecord r;
    FILE *fp;
    AirStation station;

    titleScreen();
    printf("--- ENTER AIR QUALITY READING ---\n");

    printf("\nStation ID: ");
    r.stationID = readLong();

    if (!getStation(r.stationID, &station))
    {
        printf("\n*** Error: Station not found. Add the station first. ***\n");
        pauseScreen();
        return;
    }

    printf("Reading date (DD-MM-YYYY): ");
    readLimitedString(r.date, 12);

    printf("\nNumber of valid source-data hours represented: ");
    r.dataHours = readInt();

    inputPollutantData(&r);
    calculateAQI(&r);

    fp = fopen(AQI_FILE, "ab");
    if (fp == NULL)
    {
        printf("\n*** Error: Could not open AQI data file. ***\n");
        pauseScreen();
        return;
    }

    fwrite(&r, sizeof(AQIRecord), 1, fp);
    fclose(fp);

    printf("\n");
    printLine();

    if (r.aqi < 0)
    {
        printf("*** AQI NOT CALCULATED ***\n");
        printf("\nReason: at least 3 AQI pollutants, including PM10 or PM2.5,\n");
        printf("and at least 16 hours of source data are required by\n");
        printf("the project guard rules.\n");
    }
    else
    {
        printf("Station: %s\n", station.stationName);
        printf("AQI: %d\n", r.aqi);
        printf("Category: %s\n", aqiCategory(r.aqi));
        printf("Responsible pollutant: %s\n", r.responsible);
    }

    printLine();
    pauseScreen();
}

/* ------------------------------------------------------------------
   AQI REPORTS
   ------------------------------------------------------------------ */

void showDetailedRecord(AQIRecord *r)
{
    int i;
    printf("\nDate: %s\n", r->date);
    printf("Data hours: %d\n", r->dataHours);
    printLine();
    printf("%-12s %-12s %-12s\n", "Pollutant", "Reading", "Sub-index");
    printLine();

    for (i = 0; i < 8; i++)
    {
        switch (i)
        {
            case 0: printf("%-12s %-12.2f ", "PM10", r->pm10); break;
            case 1: printf("%-12s %-12.2f ", "PM2.5", r->pm25); break;
            case 2: printf("%-12s %-12.2f ", "NO2", r->no2); break;
            case 3: printf("%-12s %-12.2f ", "O3", r->o3); break;
            case 4: printf("%-12s %-12.2f ", "CO", r->co); break;
            case 5: printf("%-12s %-12.2f ", "SO2", r->so2); break;
            case 6: printf("%-12s %-12.2f ", "NH3", r->nh3); break;
            case 7: printf("%-12s %-12.2f ", "Pb", r->pb); break;
        }

        if (r->subIndex[i] < 0)
            printf("%-12s\n", "N/A");
        else
            printf("%-12d\n", r->subIndex[i]);
    }

    printLine();
    printf("Supplementary readings (not part of CPCB AQI)\n");
    printf("CO2           : %.2f\n", r->co2);
    printf("VOC           : %.2f\n", r->voc);
    printf("Formaldehyde  : %.2f\n", r->formaldehyde);
    printLine();

    printf("Station AQI   : ");
    if (r->aqi < 0)
        printf("INSUFFICIENT DATA");
    else
        printf("%d (%s)", r->aqi, aqiCategory(r->aqi));

    printf("\nResponsible pollutant: %s\n", r->responsible);
}

void detailedAQIReport()
{
    long id;
    AirStation s;
    AQIRecord r;

    titleScreen();
    printf("--- DETAILED AQI REPORT ---\n");

    printf("\nStation ID: ");
    id = readLong();

    if (!getStation(id, &s))
    {
        printf("\n*** Error: Station not found. ***\n");
        pauseScreen();
        return;
    }

    if (!getLatestAQI(id, &r))
    {
        printf("\n*** No AQI reading exists for this station. ***\n");
        pauseScreen();
        return;
    }

    printf("\nStation: %s\n", s.stationName);
    printf("Location: %s\n", s.location);
    printf("City: %s\n", s.city);

    showDetailedRecord(&r);
    pauseScreen();
}

void latestAQIReport()
{
    FILE *fp;
    AirStation s;
    AQIRecord r;

    titleScreen();
    printf("--- LATEST AQI REPORT - ALL STATIONS ---\n");

    printLine();
    printf("%-6s %-20s %-15s %-15s %-12s\n", "ID", "Station", "City", "AQI", "Status");
    printLine();

    fp = fopen(STATION_FILE, "rb");
    if (fp == NULL)
    {
        printf("No stations registered.\n");
        pauseScreen();
        return;
    }

    while (fread(&s, sizeof(AirStation), 1, fp) == 1)
    {
        printf("%-6ld %-20.20s %-15.15s ", s.stationID, s.stationName, s.city);

        if (getLatestAQI(s.stationID, &r))
        {
            if (r.aqi < 0)
            {
                printf("%-15s%-12s", "N/A", "Insufficient");
            }
            else
            {
                printf("%-15d%-12s", r.aqi, aqiCategory(r.aqi));
            }
        }
        else
        {
            printf("%-15s%-12s", "N/A", "No reading");
        }
        printf("\n");
    }

    fclose(fp);
    printLine();
    pauseScreen();
}

void cityAQIReport()
{
    FILE *fp;
    AirStation s;
    AQIRecord r;

    int stationCount = 0;
    int validStations = 0;
    float stationAQITotal = 0.0;
    float cpcbSiteAverageTotal = 0.0;
    float simpleCityAverage, cpcbStyleCityAverage;
    int i, subCount, subTotal, stationAQIUsable;

    titleScreen();
    printf("--- CITY AQI REPORT ---\n");

    printf("\nThe project shows two city-level summaries:\n");
    printf("1. Simple average of station AQIs\n");
    printf("2. CPCB-style unweighted ranking calculation using\n");
    printf("   site-level average pollutant sub-indices\n");
    printLine();

    fp = fopen(STATION_FILE, "rb");
    if (fp == NULL)
    {
        printf("No stations registered.\n");
        pauseScreen();
        return;
    }

    while (fread(&s, sizeof(AirStation), 1, fp) == 1)
    {
        stationCount++;

        if (!getLatestAQI(s.stationID, &r)) continue;

        stationAQIUsable = (r.aqi >= 0);
        if (stationAQIUsable) stationAQITotal += r.aqi;

        subCount = 0;
        subTotal = 0;

        for (i = 0; i < 8; i++)
        {
            if (r.subIndex[i] >= 0)
            {
                subCount++;
                subTotal += r.subIndex[i];
            }
        }

        if (subCount >= 3)
            cpcbSiteAverageTotal += ((float)subTotal / (float)subCount);

        if (stationAQIUsable && subCount >= 3)
            validStations++;
    }

    fclose(fp);

    printf("\nRegistered stations : %d\n", stationCount);
    printf("Usable stations     : %d\n", validStations);

    if (validStations < 3)
    {
        printf("\n*** CITY REPORT STATUS: INSUFFICIENT STATIONS ***\n");
        printf("At least 3 stations are needed for the city summary.\n");
        pauseScreen();
        return;
    }

    simpleCityAverage = stationAQITotal / (float)validStations;
    cpcbStyleCityAverage = cpcbSiteAverageTotal / (float)validStations;

    printf("\nSimple station-AQI average: %.2f\n", simpleCityAverage);
    printf("Category: %s\n", aqiCategory((int)(simpleCityAverage + 0.5)));

    printf("\nCPCB-style unweighted city-rank average: %.2f\n", cpcbStyleCityAverage);
    printf("Category: %s\n", aqiCategory((int)(cpcbStyleCityAverage + 0.5)));

    pauseScreen();
}

void viewWarrantyInfo()
{
    FILE *fp;
    AirStation s;

    titleScreen();
    printf("--- STATION WARRANTY REGISTER ---\n");

    printLine();
    printf("%-6s %-22s %-25s %-15s\n", "ID", "Station", "Built/Supplied By", "Warranty");
    printLine();

    fp = fopen(STATION_FILE, "rb");
    if (fp == NULL)
    {
        printf("No station records.\n");
        pauseScreen();
        return;
    }

    while (fread(&s, sizeof(AirStation), 1, fp) == 1)
    {
        printf("%-6ld %-22.22s %-25.25s %-15s\n",
               s.stationID, s.stationName, s.builtBy, s.warrantyExpiry);
    }

    fclose(fp);
    printLine();
    pauseScreen();
}

void viewAQIHistory()
{
    FILE *fp;
    AQIRecord r;
    long id;

    titleScreen();
    printf("--- AQI DATA HISTORY ---\n");

    printf("\nEnter station ID (0 for all stations): ");
    id = readLong();

    fp = fopen(AQI_FILE, "rb");
    if (fp == NULL)
    {
        printf("No AQI history exists.\n");
        pauseScreen();
        return;
    }

    printLine();
    printf("%-8s %-14s %-8s %-15s\n", "Station", "Date", "AQI", "Responsible");
    printLine();

    while (fread(&r, sizeof(AQIRecord), 1, fp) == 1)
    {
        if (id == 0 || r.stationID == id)
        {
            printf("%-8ld %-14s ", r.stationID, r.date);

            if (r.aqi < 0)
                printf("%-8s %-15s\n", "N/A", r.responsible);
            else
                printf("%-8d %-15s\n", r.aqi, r.responsible);
        }
    }

    fclose(fp);
    printLine();
    pauseScreen();
}

/* ------------------------------------------------------------------
   OFFICIAL: INDUSTRIAL UNIT MANAGEMENT
   ------------------------------------------------------------------ */

void addIndustry()
{
    IndustryUnit u;
    FILE *fp;

    titleScreen();
    printf("--- REGISTER INDUSTRIAL UNIT ---\n");

    printf("\nIndustrial Unit ID: ");
    u.industryID = readLong();

    if (industryExists(u.industryID))
    {
        printf("\n*** Error: Industrial Unit ID already exists. ***\n");
        pauseScreen();
        return;
    }

    printf("Industry name: ");
    readLimitedString(u.industryName, 40);

    printf("Industrial zone: ");
    readLimitedString(u.zone, 40);

    printf("\nEnter project/demo emission limits.\n");
    printf("These are configurable values, not automatic claims of legal limits.\n");

    printf("\nPM10 limit: "); u.limitPM10 = readFloat();
    printf("PM2.5 limit: "); u.limitPM25 = readFloat();
    printf("SO2 limit: "); u.limitSO2 = readFloat();
    printf("NO2 limit: "); u.limitNO2 = readFloat();
    printf("CO limit: "); u.limitCO = readFloat();
    printf("Penalty rate per unit excess (demo): "); u.penaltyRate = readFloat();

    fp = fopen(INDUSTRY_FILE, "ab");
    if (fp == NULL)
    {
        printf("\n*** Error: Could not open industry file. ***\n");
        pauseScreen();
        return;
    }

    fwrite(&u, sizeof(IndustryUnit), 1, fp);
    fclose(fp);

    printf("\n>>> Industrial unit registered. <<<\n");
    pauseScreen();
}

void auditIndustry()
{
    IndustryUnit u;
    AuditRecord a;
    FILE *fp;
    float excess;

    titleScreen();
    printf("--- INDUSTRIAL EMISSION AUDIT ---\n");

    printf("\nIndustrial Unit ID: ");
    a.industryID = readLong();

    if (!getIndustry(a.industryID, &u))
    {
        printf("\n*** Error: Industrial unit not found. Register it first. ***\n");
        pauseScreen();
        return;
    }

    printf("Audit date (DD-MM-YYYY): ");
    readLimitedString(a.date, 12);

    printf("\nEnter measured emissions.\n");
    printf("PM10 : "); a.pm10 = readFloat();
    printf("PM2.5: "); a.pm25 = readFloat();
    printf("SO2  : "); a.so2 = readFloat();
    printf("NO2  : "); a.no2 = readFloat();
    printf("CO   : "); a.co = readFloat();

    excess = 0.0;
    if (a.pm10 > u.limitPM10) excess += a.pm10 - u.limitPM10;
    if (a.pm25 > u.limitPM25) excess += a.pm25 - u.limitPM25;
    if (a.so2 > u.limitSO2) excess += a.so2 - u.limitSO2;
    if (a.no2 > u.limitNO2) excess += a.no2 - u.limitNO2;
    if (a.co > u.limitCO) excess += a.co - u.limitCO;

    a.totalExcess = excess;
    a.violation = (excess > 0.0) ? 1 : 0;
    a.simulatedPenalty = excess * u.penaltyRate;

    fp = fopen(AUDIT_FILE, "ab");
    if (fp == NULL)
    {
        printf("\n*** Error: Could not open audit file. ***\n");
        pauseScreen();
        return;
    }

    fwrite(&a, sizeof(AuditRecord), 1, fp);
    fclose(fp);

    printLine();
    printf("Industry: %s\n", u.industryName);
    printf("Zone    : %s\n", u.zone);

    if (a.violation)
    {
        printf("\n!!! EMISSION VIOLATION DETECTED !!!\n");
        printf("Total excess units: %.2f\n", a.totalExcess);
        printf("Simulated penalty : %.2f\n", a.simulatedPenalty);
        printf("Action            : REFER TO AUTHORITY / REVIEW\n");
    }
    else
    {
        printf("\n>>> NO CONFIGURED LIMIT EXCEEDED <<<\n");
    }

    printLine();
    pauseScreen();
}

void viewIndustrialAlerts()
{
    FILE *fp;
    AuditRecord a;
    IndustryUnit u;

    titleScreen();
    printf("--- INDUSTRIAL AUDIT ALERTS ---\n");

    printLine();
    printf("%-7s %-18s %-12s %-10s\n", "ID", "Industry", "Date", "Status");
    printLine();

    fp = fopen(AUDIT_FILE, "rb");
    if (fp == NULL)
    {
        printf("No industrial audits yet.\n");
        pauseScreen();
        return;
    }

    while (fread(&a, sizeof(AuditRecord), 1, fp) == 1)
    {
        printf("%-7ld ", a.industryID);

        if (getIndustry(a.industryID, &u))
            printf("%-18.18s ", u.industryName);
        else
            printf("%-18s ", "Unknown");

        printf("%-12s ", a.date);

        if (a.violation)
            printf("%-10s\n", "!VIOLATION!");
        else
            printf("%-10s\n", "CLEAR");
    }

    fclose(fp);
    printLine();
    pauseScreen();
}

/* ------------------------------------------------------------------
   USER / PUBLIC MENU
   ------------------------------------------------------------------ */

void userMenu()
{
    int choice;

    while (1)
    {
        titleScreen();
        printf("--- PUBLIC / USER DASHBOARD ---\n");

        printf("\n+----------------------------------------------+\n");
        printf("| 1. View latest AQI for all stations          |\n");
        printf("| 2. Search detailed station AQI               |\n");
        printf("| 3. View city AQI summary                     |\n");
        printf("| 4. View station directory & warranty         |\n");
        printf("| 5. View AQI history                          |\n");
        printf("| 6. View industrial alerts                    |\n");
        printf("| 7. Return to login menu                      |\n");
        printf("+----------------------------------------------+\n");

        printf("\nChoose option: ");
        choice = readInt();

        switch (choice)
        {
            case 1: latestAQIReport(); break;
            case 2: detailedAQIReport(); break;
            case 3: cityAQIReport(); break;
            case 4: viewStationDirectory(); viewWarrantyInfo(); break;
            case 5: viewAQIHistory(); break;
            case 6: viewIndustrialAlerts(); break;
            case 7: return;
            default:
                printf("\n*** Invalid option. ***\n");
                pauseScreen();
        }
    }
}

/* ------------------------------------------------------------------
   OFFICIAL LOGIN + MENU
   ------------------------------------------------------------------ */

int officialLogin()
{
    char password[30];

    titleScreen();
    printf("--- OFFICIAL LOGIN ---\n");

    printf("\nOfficial password: ");
    readLimitedString(password, 30);

    if (strcmp(password, OFFICIAL_PASSWORD) == 0)
    {
        printf("\n>>> Login successful. <<<\n");
        pauseScreen();
        return 1;
    }

    printf("\n*** Incorrect password. ***\n");
    printf("Opening public/user access instead.\n");
    pauseScreen();
    return 0;
}

void officialMenu()
{
    int choice;

    while (1)
    {
        titleScreen();
        printf("--- OFFICIAL / MUNICIPAL DASHBOARD ---\n");

        printf("\n+------------------------------------------------+\n");
        printf("| 1. Register new air station                    |\n");
        printf("| 2. Enter / save air-quality reading            |\n");
        printf("| 3. View station register                       |\n");
        printf("| 4. View latest AQI report                      |\n");
        printf("| 5. Detailed AQI report                         |\n");
        printf("| 6. City AQI report                             |\n");
        printf("| 7. Register industrial unit                    |\n");
        printf("| 8. Run industrial emission audit               |\n");
        printf("| 9. View industrial alerts                      |\n");
        printf("| 10. View AQI history                           |\n");
        printf("| 11. Warranty register                          |\n");
        printf("| 12. Logout                                     |\n");
        printf("+------------------------------------------------+\n");

        printf("\nChoose option: ");
        choice = readInt();

        switch (choice)
        {
            case 1: addStation(); break;
            case 2: recordAQIReading(); break;
            case 3: viewStationDirectory(); break;
            case 4: latestAQIReport(); break;
            case 5: detailedAQIReport(); break;
            case 6: cityAQIReport(); break;
            case 7: addIndustry(); break;
            case 8: auditIndustry(); break;
            case 9: viewIndustrialAlerts(); break;
            case 10: viewAQIHistory(); break;
            case 11: viewWarrantyInfo(); break;
            case 12: return;
            default:
                printf("\n*** Invalid option. ***\n");
                pauseScreen();
        }
    }
}

/* ------------------------------------------------------------------
   MAIN LOGIN INTERFACE
   ------------------------------------------------------------------ */

int main()
{
    int choice;
    int loginResult;

    while (1)
    {
        titleScreen();
        printf("--- SELECT ACCESS LEVEL ---\n");

        printf("\n+--------------------------------------+\n");
        printf("| 1. Official Login                    |\n");
        printf("| 2. User / Public Access              |\n");
        printf("| 3. Exit                              |\n");
        printf("+--------------------------------------+\n");

        printf("\nChoose option: ");
        choice = readInt();

        switch (choice)
        {
            case 1:
                loginResult = officialLogin();
                if (loginResult) officialMenu();
                else userMenu();
                break;
            case 2:
                userMenu();
                break;
            case 3:
                titleScreen();
                printf("Thank you for using the Municipal AQI System.\n\n");
                return 0;
            default:
                printf("\n*** Invalid option. ***\n");
                pauseScreen();
        }
    }
}