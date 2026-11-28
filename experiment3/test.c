/*
    Title   : Municipal Air Quality Index (AQI) & Industrial Emission Auditor (v2)
    Files   : STATIONS.DAT, AQI_DATA.DAT, INDUSTRY.DAT, AUDIT.DAT
*/

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define DEFAULT_OFFICIAL_PASSWORD "AIR2026"
#define MAX_RECORDS 500

#define STATION_FILE  "STATIONS.DAT"
#define AQI_FILE      "AQI_DATA.DAT"
#define INDUSTRY_FILE "INDUSTRY.DAT"
#define AUDIT_FILE    "AUDIT.DAT"

/* ---------------- GLOBAL 1D & 2D LOOKUP ARRAYS (MODULE 4) ---------------- */

char pollutantNames[8][10] = {
    "PM10", "PM2.5", "NO2", "O3", "CO", "SO2", "NH3", "Pb"
};

char pollutantRanges[8][12] = {
    "0-430+", "0-250+", "0-400+", "0-748+",
    "0-34+",  "0-1600+", "0-1800+", "0-3.5+"
};

/* CPCB 24-hr/8-hr safe limits */
float safeLimits[8] = {
    100.0, 60.0, 80.0, 100.0, 2.0, 80.0, 400.0, 1.0
};

char indPollutants[5][10] = {
    "PM10", "PM2.5", "SO2", "NO2", "CO"
};

/* Upgraded 6-Band CPCB Breakpoints (Good -> Satisfactory -> Moderate -> Poor -> Very Poor -> Severe) */
float concentrationLow[8][6] = {
    {0.0, 51.0, 101.0, 251.0, 351.0, 431.0},   /* PM10 */
    {0.0, 31.0, 61.0,  91.0,  121.0, 251.0},   /* PM2.5 */
    {0.0, 41.0, 81.0,  181.0, 281.0, 401.0},   /* NO2 */
    {0.0, 51.0, 101.0, 169.0, 209.0, 749.0},   /* O3 */
    {0.0, 1.1,  2.1,   10.1,  17.1,  34.1},    /* CO */
    {0.0, 41.0, 81.0,  381.0, 801.0, 1601.0},  /* SO2 */
    {0.0, 201.0, 401.0, 801.0, 1201.0, 1801.0},/* NH3 */
    {0.0, 0.6,  1.1,   2.1,   3.1,   3.6}      /* Pb */
};

float concentrationHigh[8][6] = {
    {50.0,  100.0, 250.0, 350.0,  430.0,  550.0},  /* PM10 */
    {30.0,  60.0,  90.0,  120.0,  250.0,  380.0},  /* PM2.5 */
    {40.0,  80.0,  180.0, 280.0,  400.0,  520.0},  /* NO2 */
    {50.0,  100.0, 168.0, 208.0,  748.0,  900.0},  /* O3 */
    {1.0,   2.0,   10.0,  17.0,   34.0,   50.0},   /* CO */
    {40.0,  80.0,  380.0, 800.0,  1600.0, 2100.0}, /* SO2 */
    {200.0, 400.0, 800.0, 1200.0, 1800.0, 2400.0}, /* NH3 */
    {0.5,   1.0,   2.0,   3.0,    3.5,    5.0}     /* Pb */
};

int aqiLow[6]  = {0,  51,  101, 201, 301, 401};
int aqiHigh[6] = {50, 100, 200, 300, 400, 500};

/* ---------------- CUSTOM STRUCTURES (MODULE 4) ---------------- */

typedef struct {
    int stationID;
    char stationName[30];
    char city[25];
} AirStation;

typedef struct {
    int stationID;
    char date[12];
    float pollutants[8];
    int dataHours;
    int subIndex[8];
    int aqi;
    char responsible[10];
} AQIRecord;

typedef struct {
    int industryID;
    char industryName[30];
    char zone[25];
    float limits[5];
    float penaltyRate;
} IndustryUnit;

typedef struct {
    int industryID;
    char date[12];
    float measured[5];
    int violation;
    float totalExcess;
    float simulatedPenalty;
} AuditRecord;

/* ---------------- FUNCTION PROTOTYPES (MODULE 3) ---------------- */

void loadSampleData();
int subIndexForPollutant(int p, float val);
void calculateAQI(AQIRecord *r);
const char* getCategory(int aqi);
int getRiskTier(int aqi);
const char* getHealthAdvisory(int aqi);

int getStation(int id, AirStation *res);
int getIndustry(int id, IndustryUnit *res);
int getLatestAQI(int id, AQIRecord *res);
void listStationIDs();
void listIndustryIDs();

void addStation();
void recordAQI();
void editAQIReading();
void viewAQIReport();
void viewDetailedAQI();
void viewStationHistory();
void addIndustry();
void auditIndustry();
void viewAuditAlerts();
void officialMenu();
void publicMenu();

/* ---------------- PRE-LOADED MUMBAI DATA WITH 3-DAY HISTORY ---------------- */

void loadSampleData() {
    FILE *fp = fopen(STATION_FILE, "rb");
    if (fp != NULL) {
        fclose(fp);
        return; /* Already initialized; preserve saved & edited records */
    }

    int i, j, d;

    AirStation sampleStations[10] = {
        {101, "Colaba",               "Mumbai"},
        {102, "Borivali East",        "Mumbai"},
        {103, "Kurla",                "Mumbai"},
        {104, "Worli",                "Mumbai"},
        {105, "Mulund West",          "Mumbai"},
        {106, "Sion",                 "Mumbai"},
        {107, "Malad West",           "Mumbai"},
        {108, "Bandra Kurla Complex", "Mumbai"},
        {109, "Andheri East",         "Mumbai"},
        {110, "Deonar",               "Mumbai"}
    };

    float baseReadings[10][8] = {
        {54.0,  33.0, 22.0, 38.0, 0.7, 11.0, 18.0, 0.2}, /* Colaba */
        {65.0,  39.0, 25.0, 40.0, 0.8, 12.0, 20.0, 0.2}, /* Borivali East */
        {77.0,  46.0, 32.0, 44.0, 0.9, 14.0, 24.0, 0.3}, /* Kurla */
        {78.0,  47.0, 30.0, 48.0, 0.8, 15.0, 22.0, 0.2}, /* Worli */
        {83.0,  50.0, 28.0, 42.0, 0.9, 13.0, 25.0, 0.3}, /* Mulund West */
        {92.0,  55.0, 38.0, 46.0, 1.1, 18.0, 28.0, 0.3}, /* Sion */
        {109.0, 62.0, 42.0, 52.0, 1.2, 16.0, 30.0, 0.4}, /* Malad West */
        {146.0, 68.0, 50.0, 58.0, 1.4, 20.0, 34.0, 0.4}, /* BKC */
        {148.0, 70.0, 48.0, 54.0, 1.3, 19.0, 32.0, 0.4}, /* Andheri East */
        {184.0, 77.0, 58.0, 62.0, 1.6, 26.0, 40.0, 0.5}  /* Deonar */
    };

    char sampleDates[3][12] = {"22-11-2026", "23-11-2026", "24-11-2026"};
    float dayScale[3] = {1.12, 1.05, 1.00};

    fp = fopen(STATION_FILE, "wb");
    if (fp != NULL) {
        fwrite(sampleStations, sizeof(AirStation), 10, fp);
        fclose(fp);
    }

    fp = fopen(AQI_FILE, "wb");
    if (fp != NULL) {
        for (d = 0; d < 3; d++) {
            for (i = 0; i < 10; i++) {
                AQIRecord r;
                r.stationID = sampleStations[i].stationID;
                strcpy(r.date, sampleDates[d]);
                r.dataHours = 24;
                for (j = 0; j < 8; j++) {
                    r.pollutants[j] = baseReadings[i][j] * dayScale[d];
                }
                calculateAQI(&r);
                fwrite(&r, sizeof(AQIRecord), 1, fp);
            }
        }
        fclose(fp);
    }

    IndustryUnit sampleInd[3] = {
        {201, "Mahul Refinery Unit",   "Chembur Zone", {100.0, 60.0, 80.0, 80.0, 2.0}, 500.0},
        {202, "Andheri Steel Works",   "Andheri MIDC", {100.0, 60.0, 80.0, 80.0, 2.0}, 400.0},
        {203, "Deonar Chemical Plant", "Deonar Zone",  {100.0, 60.0, 80.0, 80.0, 2.0}, 600.0}
    };

    fp = fopen(INDUSTRY_FILE, "wb");
    if (fp != NULL) {
        fwrite(sampleInd, sizeof(IndustryUnit), 3, fp);
        fclose(fp);
    }

    float sampleAudits[3][5] = {
        {90.0,  52.0, 65.0, 60.0, 1.5},
        {135.0, 72.0, 85.0, 70.0, 1.8},
        {160.0, 85.0, 95.0, 88.0, 2.5}
    };

    fp = fopen(AUDIT_FILE, "wb");
    if (fp != NULL) {
        for (i = 0; i < 3; i++) {
            AuditRecord a;
            float excess = 0.0;
            a.industryID = sampleInd[i].industryID;
            strcpy(a.date, "24-11-2026");
            for (j = 0; j < 5; j++) {
                a.measured[j] = sampleAudits[i][j];
                if (a.measured[j] > sampleInd[i].limits[j]) {
                    excess += (a.measured[j] - sampleInd[i].limits[j]);
                }
            }
            a.totalExcess = excess;
            a.violation = (excess > 0.0) ? 1 : 0;
            a.simulatedPenalty = excess * sampleInd[i].penaltyRate;
            fwrite(&a, sizeof(AuditRecord), 1, fp);
        }
        fclose(fp);
    }
}

/* ---------------- UPGRADED AQI & HEALTH RISK ENGINE ---------------- */

int subIndexForPollutant(int p, float val) {
    int i;
    float result;

    if (val < 0.0)
        return -1;

    /* Continuous 6-band linear interpolation up to AQI 500 */
    for (i = 0; i < 6; i++) {
        if (val <= concentrationHigh[p][i]) {
            if (val < concentrationLow[p][i])
                val = concentrationLow[p][i];
            result = ((float)(aqiHigh[i] - aqiLow[i]) /
                     (concentrationHigh[p][i] - concentrationLow[p][i])) *
                     (val - concentrationLow[p][i]) + aqiLow[i];
            return (int)(result + 0.5);
        }
    }

    /* Above upper Severe threshold caps at 500 */
    return 500;
}

void calculateAQI(AQIRecord *r) {
    int i, count = 0, hasPM = 0, maxAQI = -1, maxIndex = -1;

    for (i = 0; i < 8; i++) {
        r->subIndex[i] = subIndexForPollutant(i, r->pollutants[i]);

        if (r->subIndex[i] >= 0) {
            count++;
            if (i == 0 || i == 1)
                hasPM = 1;

            if (r->subIndex[i] > maxAQI) {
                maxAQI = r->subIndex[i];
                maxIndex = i;
            }
        }
    }

    /* CPCB Validity Rules: min 3 pollutants, PM10 or PM2.5 present, >= 16 hrs */
    if (count < 3 || hasPM == 0 || r->dataHours < 16) {
        r->aqi = -1;
        strcpy(r->responsible, "NONE");
    } else {
        r->aqi = maxAQI;
        strcpy(r->responsible, pollutantNames[maxIndex]);
    }
}

const char* getCategory(int aqi) {
    if (aqi < 0)    return "Insufficient";
    if (aqi <= 50)  return "Good";
    if (aqi <= 100) return "Satisfactory";
    if (aqi <= 200) return "Moderate";
    if (aqi <= 300) return "Poor";
    if (aqi <= 400) return "Very Poor";
    return "Severe";
}

int getRiskTier(int aqi) {
    if (aqi < 0)    return 0;
    if (aqi <= 50)  return 1;
    if (aqi <= 100) return 2;
    if (aqi <= 200) return 3;
    if (aqi <= 300) return 4;
    if (aqi <= 400) return 5;
    return 6;
}

const char* getHealthAdvisory(int aqi) {
    if (aqi < 0)    return "Insufficient sensor readings; verify local monitoring status.";
    if (aqi <= 50)  return "Clean air. Ideal for outdoor exercise and natural home ventilation.";
    if (aqi <= 100) return "Acceptable air. Sensitive individuals should monitor minor symptoms.";
    if (aqi <= 200) return "Moderate pollution. Asthma, lung, and heart patients should limit long exertion.";
    if (aqi <= 300) return "Poor air. Wear an N95 mask outdoors and avoid heavy jogging near traffic.";
    if (aqi <= 400) return "Very Poor air. Move workouts indoors, close windows, and run an air purifier.";
    return "Severe emergency. Stay indoors, use HEPA filtration, and wear N95 if stepping out.";
}

/* ---------------- BINARY FILE SEARCH HELPERS ---------------- */

int getStation(int id, AirStation *res) {
    FILE *fp = fopen(STATION_FILE, "rb");
    AirStation s;
    if (fp == NULL) return 0;

    while (fread(&s, sizeof(AirStation), 1, fp) == 1) {
        if (s.stationID == id) {
            *res = s;
            fclose(fp);
            return 1;
        }
    }
    fclose(fp);
    return 0;
}

int getIndustry(int id, IndustryUnit *res) {
    FILE *fp = fopen(INDUSTRY_FILE, "rb");
    IndustryUnit u;
    if (fp == NULL) return 0;

    while (fread(&u, sizeof(IndustryUnit), 1, fp) == 1) {
        if (u.industryID == id) {
            *res = u;
            fclose(fp);
            return 1;
        }
    }
    fclose(fp);
    return 0;
}

int getLatestAQI(int id, AQIRecord *res) {
    FILE *fp = fopen(AQI_FILE, "rb");
    AQIRecord r;
    int found = 0;
    if (fp == NULL) return 0;

    while (fread(&r, sizeof(AQIRecord), 1, fp) == 1) {
        if (r.stationID == id) {
            *res = r;
            found = 1;
        }
    }
    fclose(fp);
    return found;
}

void listStationIDs() {
    FILE *fp = fopen(STATION_FILE, "rb");
    AirStation s;
    int count = 0;
    if (fp == NULL) return;

    printf("Stations: ");
    while (fread(&s, sizeof(AirStation), 1, fp) == 1) {
        printf("[%d:%s] ", s.stationID, s.stationName);
        count++;
        if (count % 4 == 0) printf("\n          ");
    }
    printf("\n");
    fclose(fp);
}

void listIndustryIDs() {
    FILE *fp = fopen(INDUSTRY_FILE, "rb");
    IndustryUnit u;
    if (fp == NULL) return;

    printf("Industries: ");
    while (fread(&u, sizeof(IndustryUnit), 1, fp) == 1) {
        printf("[%d:%s] ", u.industryID, u.industryName);
    }
    printf("\n");
    fclose(fp);
}

/* ---------------- STATION & AQI OPERATIONS ---------------- */

void addStation() {
    AirStation s, temp;
    FILE *fp;

    printf("\n--- REGISTER AIR STATION ---\n");
    listStationIDs();
    printf("New Station ID: ");
    scanf("%d", &s.stationID);

    if (getStation(s.stationID, &temp)) {
        printf("Error: Station ID already exists.\n");
        return;
    }

    printf("Station / Area Name: ");
    scanf(" %[^\n]", s.stationName);
    printf("City: ");
    scanf(" %[^\n]", s.city);

    fp = fopen(STATION_FILE, "ab");
    if (fp == NULL) {
        printf("Error opening station file.\n");
        return;
    }
    fwrite(&s, sizeof(AirStation), 1, fp);
    fclose(fp);

    printf("Station registered successfully.\n");
}

void recordAQI() {
    AQIRecord r;
    AirStation s;
    FILE *fp;
    int i;

    printf("\n--- ENTER NEW AQI READING ---\n");
    listStationIDs();
    printf("Station ID: ");
    scanf("%d", &r.stationID);

    if (!getStation(r.stationID, &s)) {
        printf("Error: Station not found. Register it first.\n");
        return;
    }

    printf("Date (DD-MM-YYYY): ");
    scanf("%s", r.date);
    printf("Valid Data Hours (0-24): ");
    scanf("%d", &r.dataHours);

    printf("Enter pollutant values (-1 if unavailable):\n");
    for (i = 0; i < 8; i++) {
        printf("  %-5s [Range %-8s | Safe <= %.1f]: ",
               pollutantNames[i], pollutantRanges[i], safeLimits[i]);
        scanf("%f", &r.pollutants[i]);
    }

    calculateAQI(&r);

    fp = fopen(AQI_FILE, "ab");
    if (fp == NULL) {
        printf("Error opening AQI file.\n");
        return;
    }
    fwrite(&r, sizeof(AQIRecord), 1, fp);
    fclose(fp);

    printf("\nStation: %s (%s)\n", s.stationName, s.city);
    if (r.aqi < 0) {
        printf("AQI NOT CALCULATED (Need >= 3 pollutants, PM10/PM2.5, and >= 16 hrs).\n");
    } else {
        printf("AQI: %d (%s) | Responsible: %s | Risk Tier: %d/6\n",
               r.aqi, getCategory(r.aqi), r.responsible, getRiskTier(r.aqi));
        printf("Advisory: %s\n", getHealthAdvisory(r.aqi));
    }
}

void editAQIReading() {
    AQIRecord recordList[MAX_RECORDS];
    AirStation s;
    FILE *fp;
    int total = 0, targetIdx = -1, id, i;

    printf("\n--- EDIT / UPDATE STATION AQI READING ---\n");
    listStationIDs();
    printf("Enter Station ID to edit: ");
    scanf("%d", &id);

    if (!getStation(id, &s)) {
        printf("Error: Station not found.\n");
        return;
    }

    fp = fopen(AQI_FILE, "rb");
    if (fp == NULL) {
        printf("No AQI records found to edit.\n");
        return;
    }

    while (total < MAX_RECORDS && fread(&recordList[total], sizeof(AQIRecord), 1, fp) == 1) {
        if (recordList[total].stationID == id) {
            targetIdx = total;
        }
        total++;
    }
    fclose(fp);

    if (targetIdx == -1) {
        printf("No existing AQI reading for %s. Use 'Add New AQI Reading' first.\n", s.stationName);
        return;
    }

    printf("\nEditing latest reading for %s (Current AQI: %d)\n",
           s.stationName, recordList[targetIdx].aqi);
    printf("New Date (DD-MM-YYYY) [was %s]: ", recordList[targetIdx].date);
    scanf("%s", recordList[targetIdx].date);
    printf("Valid Data Hours (0-24) [was %d]: ", recordList[targetIdx].dataHours);
    scanf("%d", &recordList[targetIdx].dataHours);

    printf("Enter updated pollutant values (-1 if unavailable):\n");
    for (i = 0; i < 8; i++) {
        printf("  %-5s [Range %-8s | Safe <= %-5.1f | Old: %.1f]: ",
               pollutantNames[i], pollutantRanges[i],
               safeLimits[i], recordList[targetIdx].pollutants[i]);
        scanf("%f", &recordList[targetIdx].pollutants[i]);
    }

    calculateAQI(&recordList[targetIdx]);

    fp = fopen(AQI_FILE, "wb");
    if (fp == NULL) {
        printf("Error updating AQI file.\n");
        return;
    }
    fwrite(recordList, sizeof(AQIRecord), total, fp);
    fclose(fp);

    printf("\n>>> Record Updated! New AQI for %s: ", s.stationName);
    if (recordList[targetIdx].aqi < 0) {
        printf("INSUFFICIENT DATA\n");
    } else {
        printf("%d (%s) | Culprit: %s\n",
               recordList[targetIdx].aqi,
               getCategory(recordList[targetIdx].aqi),
               recordList[targetIdx].responsible);
    }
}

void viewAQIReport() {
    FILE *fp = fopen(STATION_FILE, "rb");
    AirStation s;
    AQIRecord r;
    int validStations = 0, aboveSafe = 0;
    int minAQI = 9999, maxAQI = -1;
    char cleanestName[30] = "N/A", worstName[30] = "N/A";
    float totalAQI = 0.0, cityAvg;

    printf("\n--- CURRENT STATION & CITY AQI REPORT ---\n");
    if (fp == NULL) {
        printf("No stations registered yet.\n");
        return;
    }

    printf("%-5s %-21s %-8s %-7s %-8s %-6s %s\n",
           "ID", "Place / Station", "City", "PM10", "PM2.5", "AQI", "Status");
    printf("-------------------------------------------------------------------------\n");

    while (fread(&s, sizeof(AirStation), 1, fp) == 1) {
        printf("%-5d %-21s %-8s ", s.stationID, s.stationName, s.city);

        if (!getLatestAQI(s.stationID, &r)) {
            printf("%-7s %-8s %-6s No reading\n", "N/A", "N/A", "N/A");
            continue;
        }

        printf("%-7.1f %-8.1f ", r.pollutants[0], r.pollutants[1]);

        if (r.aqi < 0) {
            printf("%-6s Insufficient\n", "N/A");
        } else {
            printf("%-6d %s\n", r.aqi, getCategory(r.aqi));
            totalAQI += r.aqi;
            validStations++;
            if (r.aqi > 100) aboveSafe++;
            if (r.aqi < minAQI) {
                minAQI = r.aqi;
                strcpy(cleanestName, s.stationName);
            }
            if (r.aqi > maxAQI) {
                maxAQI = r.aqi;
                strcpy(worstName, s.stationName);
            }
        }
    }
    fclose(fp);

    printf("-------------------------------------------------------------------------\n");
    printf("CPCB Safe Limits: PM10 <= 100 (Range 0-430+) | PM2.5 <= 60 (Range 0-250+)\n");
    if (validStations >= 3) {
        cityAvg = totalAQI / validStations;
        printf("Mumbai City Average AQI (%d places): %.2f (%s)\n",
               validStations, cityAvg, getCategory((int)(cityAvg + 0.5)));
        printf("Cleanest Area: %s (%d) | Worst Hotspot: %s (%d) | Above Safe (>100): %d\n",
               cleanestName, minAQI, worstName, maxAQI, aboveSafe);
        printf("City Advisory: %s\n", getHealthAdvisory((int)(cityAvg + 0.5)));
    } else {
        printf("City Summary: Need at least 3 valid stations (Found: %d).\n", validStations);
    }
}

void viewDetailedAQI() {
    int id, i;
    float diff;
    AirStation s;
    AQIRecord r;

    printf("\n--- DETAILED STATION AQI & SAFE LIMIT CHECK ---\n");
    listStationIDs();
    printf("Enter Station ID: ");
    scanf("%d", &id);

    if (!getStation(id, &s) || !getLatestAQI(id, &r)) {
        printf("Station or AQI reading not found.\n");
        return;
    }

    printf("\nPlace: %s, %s | Date: %s | Hours: %d\n",
           s.stationName, s.city, r.date, r.dataHours);
    printf("%-9s %-10s %-10s %-10s %-12s %s\n",
           "Pollutant", "Reading", "Range", "Safe Lim", "Diff (+/-)", "Sub-Index");
    printf("-------------------------------------------------------------------\n");

    for (i = 0; i < 8; i++) {
        printf("%-9s ", pollutantNames[i]);
        if (r.pollutants[i] < 0) {
            printf("%-10s %-10s %-10.1f %-12s N/A\n",
                   "N/A", pollutantRanges[i], safeLimits[i], "N/A");
        } else {
            diff = r.pollutants[i] - safeLimits[i];
            printf("%-10.2f %-10s %-10.1f %+-12.2f %d\n",
                   r.pollutants[i], pollutantRanges[i],
                   safeLimits[i], diff, r.subIndex[i]);
        }
    }

    printf("-------------------------------------------------------------------\n");
    printf("Note: '+' in Diff means ABOVE safe limit; '-' means BELOW safe limit.\n");
    if (r.aqi < 0) {
        printf("Final AQI: INSUFFICIENT DATA\n");
    } else {
        printf("Final AQI: %d (%s) | Culprit Pollutant: %s | Risk Tier: %d/6\n",
               r.aqi, getCategory(r.aqi), r.responsible, getRiskTier(r.aqi));
        printf("Health Advisory: %s\n", getHealthAdvisory(r.aqi));
    }
}

/* NEW: Chronological History & Trend Analyzer from AQI_DATA.DAT */
void viewStationHistory() {
    int id, count = 0, validCount = 0;
    int firstAQI = -1, lastAQI = -1, minAQI = 9999, maxAQI = -1;
    float sumAQI = 0.0;
    AirStation s;
    AQIRecord r;
    FILE *fp;
    const char *trend = "Insufficient";

    printf("\n--- HISTORICAL STATION AQI LOG & TREND ---\n");
    listStationIDs();
    printf("Enter Station ID: ");
    scanf("%d", &id);

    if (!getStation(id, &s)) {
        printf("Error: Station not found.\n");
        return;
    }

    fp = fopen(AQI_FILE, "rb");
    if (fp == NULL) {
        printf("No historical records found.\n");
        return;
    }

    printf("\nHistory Place: %s, %s\n", s.stationName, s.city);
    printf("%-12s %-7s %-8s %-6s %-13s %s\n",
           "Date", "PM10", "PM2.5", "AQI", "Status", "Culprit");
    printf("-----------------------------------------------------------------\n");

    while (fread(&r, sizeof(AQIRecord), 1, fp) == 1) {
        if (r.stationID == id) {
            count++;
            printf("%-12s %-7.1f %-8.1f ", r.date, r.pollutants[0], r.pollutants[1]);
            if (r.aqi < 0) {
                printf("%-6s %-13s %s\n", "N/A", "Insufficient", "NONE");
            } else {
                printf("%-6d %-13s %s\n", r.aqi, getCategory(r.aqi), r.responsible);
                if (firstAQI == -1) firstAQI = r.aqi;
                lastAQI = r.aqi;
                if (r.aqi < minAQI) minAQI = r.aqi;
                if (r.aqi > maxAQI) maxAQI = r.aqi;
                sumAQI += r.aqi;
                validCount++;
            }
        }
    }
    fclose(fp);

    printf("-----------------------------------------------------------------\n");
    if (validCount >= 2) {
        if (lastAQI < firstAQI - 3)      trend = "Improving";
        else if (lastAQI > firstAQI + 3) trend = "Worsening";
        else                             trend = "Stable";
    } else if (validCount == 1) {
        trend = "Single Reading";
    }

    if (validCount > 0) {
        printf("History Summary: Records=%d | Min=%d | Max=%d | Avg=%.1f | Trend=%s\n",
               count, minAQI, maxAQI, sumAQI / validCount, trend);
    } else {
        printf("No valid historical AQI readings found for %s.\n", s.stationName);
    }
}

/* ---------------- INDUSTRIAL EMISSION AUDITOR ---------------- */

void addIndustry() {
    IndustryUnit u, temp;
    FILE *fp;
    int i;

    printf("\n--- REGISTER INDUSTRIAL UNIT ---\n");
    listIndustryIDs();
    printf("New Industry ID: ");
    scanf("%d", &u.industryID);

    if (getIndustry(u.industryID, &temp)) {
        printf("Error: Industry ID already exists.\n");
        return;
    }

    printf("Industry Name: ");
    scanf(" %[^\n]", u.industryName);
    printf("Industrial Zone: ");
    scanf(" %[^\n]", u.zone);

    printf("Enter permissible emission limits (Standard: PM10=100, PM2.5=60):\n");
    for (i = 0; i < 5; i++) {
        printf("  %s limit: ", indPollutants[i]);
        scanf("%f", &u.limits[i]);
    }
    printf("Penalty rate per unit excess: ");
    scanf("%f", &u.penaltyRate);

    fp = fopen(INDUSTRY_FILE, "ab");
    if (fp == NULL) {
        printf("Error opening industry file.\n");
        return;
    }
    fwrite(&u, sizeof(IndustryUnit), 1, fp);
    fclose(fp);

    printf("Industrial unit registered successfully.\n");
}

void auditIndustry() {
    IndustryUnit u;
    AuditRecord a;
    FILE *fp;
    int i;
    float excess = 0.0, diff;

    printf("\n--- INDUSTRIAL EMISSION AUDIT ---\n");
    listIndustryIDs();
    printf("Industry ID: ");
    scanf("%d", &a.industryID);

    if (!getIndustry(a.industryID, &u)) {
        printf("Error: Industrial unit not found.\n");
        return;
    }

    printf("Audit Date (DD-MM-YYYY): ");
    scanf("%s", a.date);

    printf("Enter measured emissions:\n");
    for (i = 0; i < 5; i++) {
        printf("  %s (Limit <= %.1f): ", indPollutants[i], u.limits[i]);
        scanf("%f", &a.measured[i]);

        diff = a.measured[i] - u.limits[i];
        printf("     -> Deviation: %+.2f\n", diff);
        if (diff > 0.0) {
            excess += diff;
        }
    }

    a.totalExcess = excess;
    a.violation = (excess > 0.0) ? 1 : 0;
    a.simulatedPenalty = excess * u.penaltyRate;

    fp = fopen(AUDIT_FILE, "ab");
    if (fp == NULL) {
        printf("Error opening audit file.\n");
        return;
    }
    fwrite(&a, sizeof(AuditRecord), 1, fp);
    fclose(fp);

    printf("\nIndustry: %s (%s)\n", u.industryName, u.zone);
    if (a.violation == 1) {
        printf("!!! VIOLATION DETECTED !!!\n");
        printf("Total Excess: +%.2f | Penalty: %.2f\n", a.totalExcess, a.simulatedPenalty);
    } else {
        printf("Status: CLEAR (Within emission limits)\n");
    }
}

void viewAuditAlerts() {
    FILE *fp = fopen(AUDIT_FILE, "rb");
    AuditRecord a;
    IndustryUnit u;

    printf("\n--- INDUSTRIAL AUDIT ALERTS ---\n");
    if (fp == NULL) {
        printf("No audits recorded yet.\n");
        return;
    }

    printf("%-5s %-22s %-12s %-11s %-10s %s\n",
           "ID", "Industry", "Date", "Status", "Excess", "Penalty");
    printf("------------------------------------------------------------------------\n");

    while (fread(&a, sizeof(AuditRecord), 1, fp) == 1) {
        printf("%-5d ", a.industryID);
        if (getIndustry(a.industryID, &u))
            printf("%-22s ", u.industryName);
        else
            printf("%-22s ", "Unknown");

        printf("%-12s ", a.date);
        if (a.violation == 1)
            printf("%-11s +%-9.2f %.2f\n", "VIOLATION", a.totalExcess, a.simulatedPenalty);
        else
            printf("%-11s %-10s 0.00\n", "CLEAR", "0.00");
    }
    fclose(fp);
}

/* ---------------- MENUS & MAIN ---------------- */

void officialMenu() {
    int choice;
    do {
        printf("\n================ OFFICIAL / GOVT DASHBOARD ================\n");
        printf("1. View Current Mumbai AQI Report (City Avg + Hotspots)\n");
        printf("2. View Detailed Place AQI (Ranges, +/- Limits & Advisory)\n");
        printf("3. Edit / Update Latest Place AQI Reading\n");
        printf("4. Add New AQI Reading (Appends to History)\n");
        printf("5. Register New Air Station\n");
        printf("6. Register Industrial Unit\n");
        printf("7. Run Industrial Emission Audit\n");
        printf("8. View Industrial Audit Alerts\n");
        printf("9. View Station Historical AQI Log & Trend\n");
        printf("10. Logout\n");
        printf("Choose option: ");
        scanf("%d", &choice);

        switch (choice) {
            case 1:  viewAQIReport(); break;
            case 2:  viewDetailedAQI(); break;
            case 3:  editAQIReading(); break;
            case 4:  recordAQI(); break;
            case 5:  addStation(); break;
            case 6:  addIndustry(); break;
            case 7:  auditIndustry(); break;
            case 8:  viewAuditAlerts(); break;
            case 9:  viewStationHistory(); break;
            case 10: printf("Logged out.\n"); break;
            default: printf("Invalid option.\n");
        }
    } while (choice != 10);
}

void publicMenu() {
    int choice;
    do {
        printf("\n================== PUBLIC / USER DASHBOARD ==================\n");
        printf("1. View Current Mumbai AQI Report (City Avg + Hotspots)\n");
        printf("2. View Detailed Place AQI (Ranges, +/- Limits & Advisory)\n");
        printf("3. View Industrial Emission Alerts\n");
        printf("4. View Station Historical AQI Log & Trend\n");
        printf("5. Back to Main Menu\n");
        printf("Choose option: ");
        scanf("%d", &choice);

        switch (choice) {
            case 1: viewAQIReport(); break;
            case 2: viewDetailedAQI(); break;
            case 3: viewAuditAlerts(); break;
            case 4: viewStationHistory(); break;
            case 5: break;
            default: printf("Invalid option.\n");
        }
    } while (choice != 5);
}

const char* getOfficialPassword() {
    const char *envPass = getenv("OFFICIAL_PASSWORD");
    if (envPass != NULL && envPass[0] != '\0') {
        return envPass;
    }
    return DEFAULT_OFFICIAL_PASSWORD;
}

static void printJsonStr(const char *s) {
    putchar('"');
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"') printf("\\\"");
        else if (c == '\\') printf("\\\\");
        else if (c == '\n') printf("\\n");
        else if (c == '\r') printf("\\r");
        else if (c == '\t') printf("\\t");
        else if (c < 0x20) printf("\\u%04x", c);
        else putchar(c);
    }
    putchar('"');
}

static int checkAuth(const char *pass) {
    return pass != NULL && strcmp(pass, getOfficialPassword()) == 0;
}

static void jsonReport() {
    FILE *fp = fopen(STATION_FILE, "rb");
    AirStation s;
    AQIRecord r;
    int first = 1, validStations = 0, aboveSafe = 0;
    int minAQI = 9999, maxAQI = -1;
    char cleanestName[30] = "N/A", worstName[30] = "N/A";
    float totalAQI = 0.0f;

    printf("{\"stations\":[");
    if (fp != NULL) {
        while (fread(&s, sizeof(AirStation), 1, fp) == 1) {
            int hasReading = getLatestAQI(s.stationID, &r);
            if (!first) putchar(',');
            first = 0;

            printf("{\"id\":%d,\"place\":", s.stationID);
            printJsonStr(s.stationName);
            printf(",\"city\":");
            printJsonStr(s.city);

            if (!hasReading) {
                printf(",\"pm10\":null,\"pm25\":null,\"aqi\":null,\"status\":\"No reading\"}");
            } else {
                printf(",\"pm10\":%.1f,\"pm25\":%.1f,", r.pollutants[0], r.pollutants[1]);
                if (r.aqi < 0) {
                    printf("\"aqi\":null,\"status\":\"Insufficient\"}");
                } else {
                    const char *cat = getCategory(r.aqi);
                    printf("\"aqi\":%d,\"status\":", r.aqi);
                    printJsonStr(cat);
                    putchar('}');
                    totalAQI += r.aqi;
                    validStations++;
                    if (r.aqi > 100) aboveSafe++;
                    if (r.aqi < minAQI) {
                        minAQI = r.aqi;
                        strcpy(cleanestName, s.stationName);
                    }
                    if (r.aqi > maxAQI) {
                        maxAQI = r.aqi;
                        strcpy(worstName, s.stationName);
                    }
                }
            }
        }
        fclose(fp);
    }
    printf("],\"validCount\":%d,\"aboveSafe\":%d", validStations, aboveSafe);

    if (validStations >= 3) {
        float cityAvg = totalAQI / validStations;
        int rounded = (int)(cityAvg + 0.5f);
        printf(",\"cityAverage\":%.2f,\"cityCategory\":", cityAvg);
        printJsonStr(getCategory(rounded));
        printf(",\"cleanest\":{\"name\":");
        printJsonStr(cleanestName);
        printf(",\"aqi\":%d},\"worst\":{\"name\":", minAQI);
        printJsonStr(worstName);
        printf(",\"aqi\":%d},\"advisory\":", maxAQI);
        printJsonStr(getHealthAdvisory(rounded));
    } else {
        printf(",\"cityAverage\":null");
    }
    printf("}\n");
}

static void jsonDetail(int id) {
    AirStation s;
    AQIRecord r;
    int i;

    if (!getStation(id, &s) || !getLatestAQI(id, &r)) {
        printf("{\"found\":false,\"error\":\"Station or AQI reading not found.\"}\n");
        return;
    }

    printf("{\"found\":true,\"station\":{\"id\":%d,\"place\":", s.stationID);
    printJsonStr(s.stationName);
    printf(",\"city\":");
    printJsonStr(s.city);
    printf("},\"date\":");
    printJsonStr(r.date);
    printf(",\"hours\":%d,\"pollutants\":[", r.dataHours);

    for (i = 0; i < 8; i++) {
        if (i > 0) putchar(',');
        printf("{\"name\":");
        printJsonStr(pollutantNames[i]);
        printf(",\"range\":");
        printJsonStr(pollutantRanges[i]);
        printf(",\"limit\":%.1f", safeLimits[i]);
        if (r.pollutants[i] < 0) {
            printf(",\"value\":null,\"diff\":null,\"subIndex\":null}");
        } else {
            float diff = r.pollutants[i] - safeLimits[i];
            printf(",\"value\":%.2f,\"diff\":%.2f,\"subIndex\":%d}",
                   r.pollutants[i], diff, r.subIndex[i]);
        }
    }

    printf("],\"finalAqi\":%d", r.aqi);
    if (r.aqi < 0) {
        printf(",\"category\":\"Insufficient\",\"culprit\":\"NONE\",\"riskTier\":0,\"advisory\":\"Insufficient data for CPCB AQI calculation.\"}");
    } else {
        printf(",\"category\":");
        printJsonStr(getCategory(r.aqi));
        printf(",\"culprit\":");
        printJsonStr(r.responsible);
        printf(",\"riskTier\":%d,\"advisory\":", getRiskTier(r.aqi));
        printJsonStr(getHealthAdvisory(r.aqi));
        putchar('}');
    }
    putchar('\n');
}

static void jsonHistory(int id) {
    AirStation s;
    AQIRecord r;
    FILE *fp;
    int first = 1, count = 0, validCount = 0;
    int firstAQI = -1, lastAQI = -1, minAQI = 9999, maxAQI = -1;
    float sumAQI = 0.0f;
    const char *trend = "Insufficient";

    if (!getStation(id, &s)) {
        printf("{\"found\":false,\"error\":\"Station not found.\"}\n");
        return;
    }

    printf("{\"found\":true,\"station\":{\"id\":%d,\"place\":", s.stationID);
    printJsonStr(s.stationName);
    printf(",\"city\":");
    printJsonStr(s.city);
    printf("},\"records\":[");

    fp = fopen(AQI_FILE, "rb");
    if (fp != NULL) {
        while (fread(&r, sizeof(AQIRecord), 1, fp) == 1) {
            if (r.stationID == id) {
                count++;
                if (!first) putchar(',');
                first = 0;
                printf("{\"date\":");
                printJsonStr(r.date);
                printf(",\"pm10\":%.1f,\"pm25\":%.1f", r.pollutants[0], r.pollutants[1]);
                if (r.aqi < 0) {
                    printf(",\"aqi\":null,\"category\":\"Insufficient\",\"culprit\":\"NONE\"}");
                } else {
                    printf(",\"aqi\":%d,\"category\":", r.aqi);
                    printJsonStr(getCategory(r.aqi));
                    printf(",\"culprit\":");
                    printJsonStr(r.responsible);
                    putchar('}');
                    if (firstAQI == -1) firstAQI = r.aqi;
                    lastAQI = r.aqi;
                    if (r.aqi < minAQI) minAQI = r.aqi;
                    if (r.aqi > maxAQI) maxAQI = r.aqi;
                    sumAQI += r.aqi;
                    validCount++;
                }
            }
        }
        fclose(fp);
    }

    if (validCount >= 2) {
        if (lastAQI < firstAQI - 3)      trend = "Improving";
        else if (lastAQI > firstAQI + 3) trend = "Worsening";
        else                             trend = "Stable";
    } else if (validCount == 1) {
        trend = "Single Reading";
    }

    printf("],\"count\":%d,\"validCount\":%d", count, validCount);
    if (validCount > 0) {
        printf(",\"min\":%d,\"max\":%d,\"avg\":%.1f,\"trend\":", minAQI, maxAQI, sumAQI / validCount);
        printJsonStr(trend);
    }
    printf("}\n");
}

static void jsonAlerts() {
    FILE *fp = fopen(AUDIT_FILE, "rb");
    AuditRecord a;
    IndustryUnit u;
    int first = 1, violations = 0;
    float totalPenalty = 0.0f;

    printf("{\"alerts\":[");
    if (fp != NULL) {
        while (fread(&a, sizeof(AuditRecord), 1, fp) == 1) {
            const char *indName = getIndustry(a.industryID, &u) ? u.industryName : "Unknown";
            if (!first) putchar(',');
            first = 0;
            printf("{\"industryId\":%d,\"name\":", a.industryID);
            printJsonStr(indName);
            printf(",\"date\":");
            printJsonStr(a.date);
            printf(",\"status\":%s,\"excess\":%.2f,\"penalty\":%.2f}",
                   a.violation == 1 ? "\"VIOLATION\"" : "\"CLEAR\"",
                   a.violation == 1 ? a.totalExcess : 0.0f,
                   a.violation == 1 ? a.simulatedPenalty : 0.0f);
            if (a.violation == 1) {
                violations++;
                totalPenalty += a.simulatedPenalty;
            }
        }
        fclose(fp);
    }
    printf("],\"violations\":%d,\"totalPenalty\":%.2f}\n", violations, totalPenalty);
}

static void jsonIndustries() {
    FILE *fp = fopen(INDUSTRY_FILE, "rb");
    IndustryUnit u;
    int first = 1;

    printf("{\"ok\":true,\"industries\":[");
    if (fp != NULL) {
        while (fread(&u, sizeof(IndustryUnit), 1, fp) == 1) {
            if (!first) putchar(',');
            first = 0;
            printf("{\"id\":%d,\"name\":", u.industryID);
            printJsonStr(u.industryName);
            printf(",\"zone\":");
            printJsonStr(u.zone);
            putchar('}');
        }
        fclose(fp);
    }
    printf("]}\n");
}

static void jsonAddStation(int id, const char *name, const char *city) {
    AirStation s, temp;
    FILE *fp;
    if (id <= 0 || name == NULL || name[0] == '\0' || city == NULL || city[0] == '\0') {
        printf("{\"ok\":false,\"error\":\"Valid station ID, name, and city are required.\"}\n");
        return;
    }
    if (getStation(id, &temp)) {
        printf("{\"ok\":false,\"error\":\"Station ID already exists.\"}\n");
        return;
    }
    s.stationID = id;
    strncpy(s.stationName, name, sizeof(s.stationName) - 1);
    s.stationName[sizeof(s.stationName) - 1] = '\0';
    strncpy(s.city, city, sizeof(s.city) - 1);
    s.city[sizeof(s.city) - 1] = '\0';

    fp = fopen(STATION_FILE, "ab");
    if (fp == NULL) {
        printf("{\"ok\":false,\"error\":\"Error opening station file.\"}\n");
        return;
    }
    fwrite(&s, sizeof(AirStation), 1, fp);
    fclose(fp);
    printf("{\"ok\":true}\n");
}

static void jsonSaveAQI(int isEdit, int id, const char *date, int hours, float vals[8]) {
    AirStation s;
    FILE *fp;
    int i;

    if (!getStation(id, &s)) {
        printf("{\"ok\":false,\"error\":\"Station not found.\"}\n");
        return;
    }

    if (isEdit) {
        AQIRecord recordList[MAX_RECORDS];
        int total = 0, targetIdx = -1;
        fp = fopen(AQI_FILE, "rb");
        if (fp == NULL) {
            printf("{\"ok\":false,\"error\":\"No AQI records found to edit.\"}\n");
            return;
        }
        while (total < MAX_RECORDS && fread(&recordList[total], sizeof(AQIRecord), 1, fp) == 1) {
            if (recordList[total].stationID == id) targetIdx = total;
            total++;
        }
        fclose(fp);
        if (targetIdx == -1) {
            printf("{\"ok\":false,\"error\":\"No existing AQI reading for this station.\"}\n");
            return;
        }
        strncpy(recordList[targetIdx].date, date, sizeof(recordList[targetIdx].date) - 1);
        recordList[targetIdx].date[sizeof(recordList[targetIdx].date) - 1] = '\0';
        recordList[targetIdx].dataHours = hours;
        for (i = 0; i < 8; i++) recordList[targetIdx].pollutants[i] = vals[i];
        calculateAQI(&recordList[targetIdx]);

        fp = fopen(AQI_FILE, "wb");
        if (fp == NULL) {
            printf("{\"ok\":false,\"error\":\"Error updating AQI file.\"}\n");
            return;
        }
        fwrite(recordList, sizeof(AQIRecord), total, fp);
        fclose(fp);
        printf("{\"ok\":true,\"aqi\":%d}\n", recordList[targetIdx].aqi);
    } else {
        AQIRecord r;
        r.stationID = id;
        strncpy(r.date, date, sizeof(r.date) - 1);
        r.date[sizeof(r.date) - 1] = '\0';
        r.dataHours = hours;
        for (i = 0; i < 8; i++) r.pollutants[i] = vals[i];
        calculateAQI(&r);

        fp = fopen(AQI_FILE, "ab");
        if (fp == NULL) {
            printf("{\"ok\":false,\"error\":\"Error opening AQI file.\"}\n");
            return;
        }
        fwrite(&r, sizeof(AQIRecord), 1, fp);
        fclose(fp);
        printf("{\"ok\":true,\"aqi\":%d}\n", r.aqi);
    }
}

static void jsonAddIndustry(int id, const char *name, const char *zone, float limits[5], float rate) {
    IndustryUnit u, temp;
    FILE *fp;
    int i;
    if (id <= 0 || name == NULL || name[0] == '\0' || zone == NULL || zone[0] == '\0') {
        printf("{\"ok\":false,\"error\":\"Valid industry ID, name, and zone are required.\"}\n");
        return;
    }
    if (getIndustry(id, &temp)) {
        printf("{\"ok\":false,\"error\":\"Industry ID already exists.\"}\n");
        return;
    }
    u.industryID = id;
    strncpy(u.industryName, name, sizeof(u.industryName) - 1);
    u.industryName[sizeof(u.industryName) - 1] = '\0';
    strncpy(u.zone, zone, sizeof(u.zone) - 1);
    u.zone[sizeof(u.zone) - 1] = '\0';
    for (i = 0; i < 5; i++) u.limits[i] = limits[i];
    u.penaltyRate = rate;

    fp = fopen(INDUSTRY_FILE, "ab");
    if (fp == NULL) {
        printf("{\"ok\":false,\"error\":\"Error opening industry file.\"}\n");
        return;
    }
    fwrite(&u, sizeof(IndustryUnit), 1, fp);
    fclose(fp);
    printf("{\"ok\":true}\n");
}

static void jsonAudit(int id, const char *date, float measured[5]) {
    IndustryUnit u;
    AuditRecord a;
    FILE *fp;
    int i;
    float excess = 0.0f;

    if (!getIndustry(id, &u)) {
        printf("{\"ok\":false,\"error\":\"Industrial unit not found.\"}\n");
        return;
    }
    a.industryID = id;
    strncpy(a.date, date, sizeof(a.date) - 1);
    a.date[sizeof(a.date) - 1] = '\0';
    for (i = 0; i < 5; i++) {
        a.measured[i] = measured[i];
        float diff = measured[i] - u.limits[i];
        if (diff > 0.0f) excess += diff;
    }
    a.totalExcess = excess;
    a.violation = (excess > 0.0f) ? 1 : 0;
    a.simulatedPenalty = excess * u.penaltyRate;

    fp = fopen(AUDIT_FILE, "ab");
    if (fp == NULL) {
        printf("{\"ok\":false,\"error\":\"Error opening audit file.\"}\n");
        return;
    }
    fwrite(&a, sizeof(AuditRecord), 1, fp);
    fclose(fp);
    printf("{\"ok\":true,\"violation\":%s,\"excess\":%.2f,\"penalty\":%.2f}\n",
           a.violation ? "true" : "false", a.totalExcess, a.simulatedPenalty);
}

static int runJsonCli(int argc, char *argv[]) {
    const char *cmd;
    if (argc < 3) {
        printf("{\"ok\":false,\"error\":\"Missing command.\"}\n");
        return 1;
    }
    cmd = argv[2];

    if (strcmp(cmd, "report") == 0) {
        jsonReport();
    } else if (strcmp(cmd, "detail") == 0 && argc >= 4) {
        jsonDetail(atoi(argv[3]));
    } else if (strcmp(cmd, "history") == 0 && argc >= 4) {
        jsonHistory(atoi(argv[3]));
    } else if (strcmp(cmd, "alerts") == 0) {
        jsonAlerts();
    } else if (strcmp(cmd, "login") == 0) {
        if (argc >= 4 && checkAuth(argv[3])) {
            printf("{\"ok\":true}\n");
        } else {
            printf("{\"ok\":false,\"error\":\"Wrong password.\"}\n");
        }
    } else if (strcmp(cmd, "industries") == 0) {
        if (argc < 4 || !checkAuth(argv[3])) {
            printf("{\"ok\":false,\"error\":\"Unauthorized.\"}\n");
        } else {
            jsonIndustries();
        }
    } else if (strcmp(cmd, "add-station") == 0 && argc >= 7) {
        if (!checkAuth(argv[3])) printf("{\"ok\":false,\"error\":\"Unauthorized.\"}\n");
        else jsonAddStation(atoi(argv[4]), argv[5], argv[6]);
    } else if ((strcmp(cmd, "add-aqi") == 0 || strcmp(cmd, "edit-aqi") == 0) && argc >= 15) {
        if (!checkAuth(argv[3])) {
            printf("{\"ok\":false,\"error\":\"Unauthorized.\"}\n");
        } else {
            float vals[8];
            int i;
            for (i = 0; i < 8; i++) vals[i] = (float)atof(argv[7 + i]);
            jsonSaveAQI(strcmp(cmd, "edit-aqi") == 0, atoi(argv[4]), argv[5], atoi(argv[6]), vals);
        }
    } else if (strcmp(cmd, "add-industry") == 0 && argc >= 13) {
        if (!checkAuth(argv[3])) {
            printf("{\"ok\":false,\"error\":\"Unauthorized.\"}\n");
        } else {
            float limits[5];
            int i;
            for (i = 0; i < 5; i++) limits[i] = (float)atof(argv[7 + i]);
            jsonAddIndustry(atoi(argv[4]), argv[5], argv[6], limits, (float)atof(argv[12]));
        }
    } else if (strcmp(cmd, "audit") == 0 && argc >= 11) {
        if (!checkAuth(argv[3])) {
            printf("{\"ok\":false,\"error\":\"Unauthorized.\"}\n");
        } else {
            float measured[5];
            int i;
            for (i = 0; i < 5; i++) measured[i] = (float)atof(argv[6 + i]);
            jsonAudit(atoi(argv[4]), argv[5], measured);
        }
    } else {
        printf("{\"ok\":false,\"error\":\"Unknown command or invalid arguments.\"}\n");
        return 1;
    }
    return 0;
}

int main(int argc, char *argv[]) {
    int choice;
    char pass[64];
    const char *expectedPass = getOfficialPassword();

    loadSampleData();

    if (argc > 1 && strcmp(argv[1], "--json") == 0) {
        return runJsonCli(argc, argv);
    }

    do {
        printf("\n=============================================================\n");
        printf("      MUNICIPAL AQI & INDUSTRIAL EMISSION AUDITOR (v2)\n");
        printf("=============================================================\n");
        printf("1. Official / Govt Login\n");
        printf("2. Public / User Access\n");
        printf("3. Exit\n");
        printf("Choose option: ");
        scanf("%d", &choice);

        switch (choice) {
            case 1:
                printf("Enter Official Password: ");
                scanf("%63s", pass);
                if (strcmp(pass, expectedPass) == 0) {
                    officialMenu();
                } else {
                    printf("Wrong password! Opening Public Access.\n");
                    publicMenu();
                }
                break;
            case 2:
                publicMenu();
                break;
            case 3:
                printf("Thank you for using the Municipal AQI System.\n");
                break;
            default:
                printf("Invalid option.\n");
        }
    } while (choice != 3);

    return 0;
}