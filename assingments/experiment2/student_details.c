#include <stdio.h>

int main() {
    // Variable Declarations to demonstrate basic C semantics
    char name[] = "Sahil Gandhi";
    int roll_no = 21;
    char blood_group[] = "A";
    
    char class_name[] = "FE";
    char semester[] = "I";
    
    int math = 85;
    int robotics = 87;
    int digi_electronics = 81;
    int c_prog = 89;
    
    // Arithmetic operations
    int total = math + robotics + digi_electronics + c_prog;
    float percentage = (float)total / 4.0;
    
    // Separator string for clean formatting
    const char *line = "- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -";

    // Output Generation
    printf("%s\n", line);
    printf("Name: %s\n", name);
    printf("Roll No: %d\n", roll_no);
    printf("Blood Group: %s\n", blood_group);
    
    printf("%s\n", line);
    // Using formatting specifiers (%-Xs) to left-align the table columns neatly
    printf("%-6s %-4s %-5s %-9s %-17s %-7s %-5s\n", "Class", "Sem", "Math", "Robotics", "Digi.Electronics", "C Prog", "Total");
    printf("%s\n", line);
    
    // Matching the data to the column widths
    printf("%-6s %-4s %-5d %-9d %-17d %-7d %-5d\n", class_name, semester, math, robotics, digi_electronics, c_prog, total);
    printf("%s\n", line);
    
    // Printing percentage with 1 decimal place and the %% sign
    printf("Percentage: %.1f%%\n", percentage);
    printf("%s\n", line);

    return 0;
}